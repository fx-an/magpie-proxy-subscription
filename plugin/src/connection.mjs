import { isIP } from 'node:net';
const controls = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\ud800-\udfff]/u;
function check(ok, code) { if (!ok) throw new Error(code); }
export const supportedProtocols = Object.freeze(['http', 'socks5', 'vless', 'hysteria2', 'anytls']);
const transportFields = ['tls', 'servername', 'client-fingerprint', 'alpn', 'udp', 'skip-cert-verify'];
const protocolFields = {
  http: ['server', 'port', 'username', 'password'],
  socks5: ['server', 'port', 'username', 'password'],
  vless: ['server', 'port', 'uuid', 'network', 'flow', 'reality-opts', ...transportFields],
  hysteria2: ['server', 'port', 'password', 'sni', 'client-fingerprint', 'alpn', 'obfs', 'obfs-password', 'udp', 'skip-cert-verify'],
  anytls: ['server', 'port', 'password', 'sni', 'client-fingerprint', 'alpn', 'udp', 'skip-cert-verify'],
};
function object(value, allowed, code = 'INVALID_CONNECTION') {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => allowed.includes(key)), code);
}
function text(value, max = 4096) {
  check(typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= max &&
    !controls.test(value), 'INVALID_NODE_OPTION');
  return value;
}
function server(value) {
  check(typeof value === 'string' && value.length > 0 && value.length <= 253 &&
    /^[a-zA-Z0-9.:-]+$/.test(value), 'INVALID_SERVER');
  const ip = isIP(value);
  if (ip === 6) return new URL(`http://[${value}]/`).hostname.slice(1, -1);
  if (ip === 4) return value;
  const host = value.toLowerCase();
  check(host.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)) &&
    !/(^|\.)(?:[0-9]+|0x[0-9a-f]*)$/.test(host), 'INVALID_SERVER');
  return host;
}

// Shared canonical connection fields for import and frozen-snapshot consumers.
export function canonicalConnection(protocol, record) {
  check(supportedProtocols.includes(protocol), 'UNSUPPORTED_PROTOCOL');
  object(record, protocolFields[protocol], 'UNSUPPORTED_FIELD');
  const { port, username, password } = record;
  check(Number.isInteger(port) && port > 0 && port <= 65535, 'INVALID_PORT');
  const connection = { server: server(record.server), port };
  if (['http', 'socks5'].includes(protocol) && (username !== undefined || password !== undefined)) {
    check([username, password].every(v => typeof v === 'string' && v.length &&
      !controls.test(v) && Buffer.byteLength(v) <= 255) && !username.includes(':'), 'INVALID_CREDENTIALS');
    Object.assign(connection, { username, password });
  }
  if (protocol === 'vless') {
    check(typeof record.uuid === 'string' &&
      /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(record.uuid), 'INVALID_CREDENTIALS');
    connection.uuid = record.uuid.toLowerCase();
    if (record.network !== undefined) {
      check(record.network === 'tcp' || record.network === '', 'UNSUPPORTED_TRANSPORT');
      connection.network = record.network;
    }
    if (record.flow !== undefined) {
      check(['', 'xtls-rprx-vision'].includes(record.flow), 'INVALID_NODE_OPTION');
      connection.flow = record.flow;
    }
  }
  if (protocol === 'hysteria2' || protocol === 'anytls') connection.password = text(password);
  if (protocol === 'vless' || protocol === 'hysteria2' || protocol === 'anytls') {
    for (const field of ['tls', 'udp', 'skip-cert-verify']) if (record[field] !== undefined) {
      check(typeof record[field] === 'boolean', 'INVALID_NODE_OPTION');
      check(field !== 'skip-cert-verify' || record[field] === false, 'UNSUPPORTED_TLS_POLICY');
      connection[field] = record[field];
    }
    for (const field of ['servername', 'sni']) if (record[field] !== undefined)
      connection[field] = server(record[field]);
    if (record['client-fingerprint'] !== undefined) {
      const fingerprint = text(record['client-fingerprint'], 64);
      check(/^[a-z0-9_-]+$/i.test(fingerprint), 'INVALID_NODE_OPTION');
      connection['client-fingerprint'] = fingerprint;
    }
    if (record.alpn !== undefined) {
      check(Array.isArray(record.alpn) && record.alpn.length <= 16 &&
        record.alpn.every(value => typeof value === 'string' && /^[\x21-\x7e]{1,255}$/.test(value)),
      'INVALID_NODE_OPTION');
      connection.alpn = [...record.alpn];
    }
  }
  if (record['reality-opts'] !== undefined) {
    check(record.tls === true, 'INVALID_NODE_OPTION');
    const reality = record['reality-opts'];
    object(reality, ['public-key', 'short-id', 'support-x25519mlkem768'], 'INVALID_NODE_OPTION');
    const key = reality['public-key'];
    check(typeof key === 'string' && /^[A-Za-z0-9_-]{43}$/.test(key) &&
      Buffer.from(key, 'base64url').toString('base64url') === key, 'INVALID_NODE_OPTION');
    connection['reality-opts'] = { 'public-key': key };
    if (reality['short-id'] !== undefined) {
      check(typeof reality['short-id'] === 'string' && /^(?:[a-f0-9]{2}){0,8}$/i.test(reality['short-id']), 'INVALID_NODE_OPTION');
      connection['reality-opts']['short-id'] = reality['short-id'].toLowerCase();
    }
    if (reality['support-x25519mlkem768'] !== undefined) {
      check(typeof reality['support-x25519mlkem768'] === 'boolean', 'INVALID_NODE_OPTION');
      connection['reality-opts']['support-x25519mlkem768'] = reality['support-x25519mlkem768'];
    }
  }
  if (record.obfs !== undefined) {
    check(record.obfs === '' || record.obfs === 'salamander', 'INVALID_NODE_OPTION');
    connection.obfs = record.obfs;
  }
  if (record['obfs-password'] !== undefined) {
    check(record.obfs === 'salamander', 'INVALID_NODE_OPTION');
    connection['obfs-password'] = text(record['obfs-password']);
  }
  if (record.obfs === 'salamander') check(connection['obfs-password'] !== undefined, 'INVALID_NODE_OPTION');
  return connection;
}
