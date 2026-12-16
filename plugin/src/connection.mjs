import { isIP } from 'node:net';
const controls = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\ud800-\udfff]/u;
function check(ok, code) { if (!ok) throw new Error(code); }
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
  check(record && typeof record === 'object' && !Array.isArray(record) &&
    Object.keys(record).every(key => ['server','port','username','password'].includes(key)), 'INVALID_CONNECTION');
  check(protocol === 'http' || protocol === 'socks5', 'UNSUPPORTED_PROTOCOL');
  const { port, username, password } = record;
  check(Number.isInteger(port) && port > 0 && port <= 65535, 'INVALID_PORT');
  const connection = { server: server(record.server), port };
  if (username !== undefined || password !== undefined) {
    check([username, password].every(v => typeof v === 'string' && v.length &&
      !controls.test(v) && Buffer.byteLength(v) <= 255) && !username.includes(':'), 'INVALID_CREDENTIALS');
    Object.assign(connection, { username, password });
  }
  return connection;
}
