import { canonicalConnection } from './connection.mjs';
import { isIP } from 'node:net';
import { isMap, isScalar, isSeq, Lexer, parseDocument } from 'yaml';

const maxBytes = 4 * 1024 * 1024;
const maxNodes = 5000;
const maxGroups = 256;
const maxMembers = 20000;
const controls = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\ud800-\udfff]/u;
const reserved = /^(direct|reject|reject-drop|pass|compatible|global)$/i;
const builtins = new Set(['DIRECT', 'REJECT', 'REJECT-DROP']);
export const subscriptionErrorCodes = Object.freeze([
  'INVALID_SUBSCRIPTION', 'SUBSCRIPTION_TOO_LARGE', 'INVALID_DOCUMENT', 'DOCUMENT_TOO_COMPLEX',
  'INVALID_SEQUENCE', 'INVALID_NODE_COUNT', 'INVALID_GROUP_COUNT', 'INVALID_MEMBERS',
  'INVALID_NAME', 'INVALID_URI', 'INVALID_BASE64', 'INVALID_PORT', 'INVALID_SERVER',
  'INVALID_CONNECTION', 'INVALID_CREDENTIALS', 'INVALID_NODE_OPTION', 'UNSUPPORTED_FIELD',
  'UNSUPPORTED_PROTOCOL', 'UNSUPPORTED_URI_PROTOCOL', 'UNSUPPORTED_TRANSPORT', 'UNSUPPORTED_TLS_POLICY', 'UNSUPPORTED_GROUP',
  'RESERVED_MEMBER', 'UNKNOWN_MEMBER', 'AMBIGUOUS_MEMBER', 'DUPLICATE_MEMBER', 'GROUP_CYCLE',
]);

class Invalid extends Error {}
function check(ok, code = 'INVALID_SUBSCRIPTION') {
  if (!ok) throw new Invalid(code);
}
function fields(record, allowed) {
  check(record && typeof record === 'object' && !Array.isArray(record));
  check(Object.keys(record).every(key => allowed.includes(key)), 'UNSUPPORTED_FIELD');
}
function name(value, member = false) {
  check(typeof value === 'string' && value.trim() && value.length <= 120 &&
    !controls.test(value) && !value.includes('://'), 'INVALID_NAME');
  const text = value.trim();
  check(!reserved.test(text) || member && builtins.has(text.toUpperCase()), 'RESERVED_MEMBER');
  return text;
}
function normalize(record) {
  check(record && typeof record === 'object' && !Array.isArray(record));
  const { name: label, type: protocol, ...data } = record;
  let connection;
  try { connection = canonicalConnection(protocol, data); }
  catch (error) { throw new Invalid(error.message); }
  return { name: name(label), protocol, connection: JSON.stringify(connection) };
}

// Parse the authority directly. URL would silently drop explicit default ports,
// normalize paths, and interpret some non-decimal host spellings as IPv4.
function uri(line, index) {
  check(!/[\s\\\u0000-\u001f\u007f]/.test(line), 'INVALID_URI');
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(line)?.[1]?.toLowerCase();
  if (scheme === 'anytls') return anytlsURI(line, index);
  check(!scheme || ['http', 'socks5'].includes(scheme), 'UNSUPPORTED_URI_PROTOCOL');
  const match = /^(http|socks5):\/\/(?:([^:@/?#]+):([^@/?#]+)@)?(\[[^\]]+\]|[^:@/?#]+):([0-9]{1,5})\/?(?:#([^#]+))?$/i.exec(line);
  check(match, 'INVALID_URI');
  const [, protocol, user, pass, host, port, label] = match;
  const bracketed = host.startsWith('[');
  if (bracketed) check(isIP(host.slice(1, -1)) === 6, 'INVALID_SERVER');
  return normalize({ name: label ? decodeURIComponent(label) : `Node ${index + 1}`,
    type: protocol.toLowerCase(), server: bracketed ? host.slice(1, -1) : host, port: Number(port),
    username: user && decodeURIComponent(user), password: pass && decodeURIComponent(pass) });
}
function unescapeURI(value) {
  try { return decodeURIComponent(value); }
  catch { throw new Invalid('INVALID_URI'); }
}
function anytlsURI(line, index) {
  check(line.length <= 65536 && !/%(?![a-f0-9]{2})/i.test(line), 'INVALID_URI');
  const match = /^anytls:\/\/([^@/?#]+)@(\[[^\]]+\]|[^:@/?#]+)(?::([0-9]{1,5}))?\/?(?:\?([^#]*))?(?:#([^#]*))?$/i.exec(line);
  check(match, 'INVALID_URI');
  const [, userinfo, host, port, query, label] = match;
  const bracketed = host.startsWith('[');
  if (bracketed) check(isIP(host.slice(1, -1)) === 6, 'INVALID_SERVER');
  // The standard uses username as auth. Match Mihomo's compatibility behavior
  // for explicit username:password userinfo without decoding separators first.
  const separator = userinfo.indexOf(':');
  const record = { name: label ? unescapeURI(label) : `Node ${index + 1}`, type: 'anytls',
    server: bracketed ? host.slice(1, -1) : host, port: port === undefined ? 443 : Number(port),
    password: unescapeURI(separator < 0 ? userinfo : userinfo.slice(separator + 1)) };
  if (separator >= 0) unescapeURI(userinfo.slice(0, separator));
  const params = new Map();
  for (const pair of query ? query.split('&') : []) {
    const equals = pair.indexOf('=');
    check(equals > 0, 'INVALID_URI');
    const key = unescapeURI(pair.slice(0, equals).replace(/\+/g, ' '));
    const value = unescapeURI(pair.slice(equals + 1).replace(/\+/g, ' '));
    check(['sni', 'insecure', 'fp', 'alpn', 'type'].includes(key), 'UNSUPPORTED_FIELD');
    check(!params.has(key), 'INVALID_NODE_OPTION');
    params.set(key, value);
  }
  if (params.has('type')) check(params.get('type') === 'tcp', 'UNSUPPORTED_TRANSPORT');
  if (params.has('insecure')) {
    check(['0', '1'].includes(params.get('insecure')), 'INVALID_NODE_OPTION');
    record['skip-cert-verify'] = params.get('insecure') === '1';
  }
  if (params.has('sni')) record.sni = params.get('sni');
  if (params.has('fp')) record['client-fingerprint'] = params.get('fp');
  if (params.has('alpn')) record.alpn = params.get('alpn').split(',');
  return normalize(record);
}
function uriList(text) {
  const nodes = [], seen = new Set();
  let count = 0;
  for (const [line] of text.matchAll(/[^\n]+/g)) {
    if (!line.trim()) continue;
    check(count < maxNodes, 'INVALID_NODE_COUNT');
    const node = uri(line.trim(), count++);
    // URI subscriptions have no group references. Keep the first label when
    // providers repeat the exact same normalized connection under more names.
    const identity = JSON.stringify([node.protocol, node.connection]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    nodes.push(node);
  }
  check(nodes.length, 'INVALID_NODE_COUNT');
  return { nodes, groups: [] };
}
function decode(bytes) {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
function base64List(text) {
  const encoded = text.replace(/[\r\n]/g, '');
  const bytes = Buffer.from(encoded, 'base64');
  const canonical = bytes.toString('base64');
  check(encoded === canonical || encoded === canonical.replace(/=+$/, ''), 'INVALID_BASE64');
  return uriList(decode(bytes));
}

// Read only the allowed AST shapes. Never expand aliases, apply merge keys,
// call tag constructors, or expose parser diagnostics containing source text.
function plain(node, depth = 0) {
  check(node && !node.anchor && !node.tag && depth <= 8, 'INVALID_DOCUMENT');
  if (isScalar(node)) {
    if (typeof node.value === 'number') check(/^[0-9]{1,5}$/.test(node.source), 'INVALID_PORT');
    return node.value;
  }
  if (isSeq(node)) {
    check(node.items.length <= maxNodes + maxGroups, 'INVALID_SEQUENCE');
    return node.items.map(item => plain(item, depth + 1));
  }
  check(isMap(node) && node.items.length <= 32, 'INVALID_DOCUMENT');
  const out = Object.create(null);
  for (const { key, value } of node.items) {
    check(isScalar(key) && !key.anchor && !key.tag && typeof key.value === 'string' &&
      !Object.hasOwn(out, key.value), 'INVALID_DOCUMENT');
    out[key.value] = plain(value, depth + 1);
  }
  return out;
}
// Inspect discarded settings without materializing them or resolving aliases.
// They are never copied to node payloads or to an executable core profile.
function ignored(node, depth = 0) {
  check(node && !node.anchor && !node.tag && depth <= 16, 'INVALID_DOCUMENT');
  if (isScalar(node)) return;
  if (isSeq(node)) {
    check(node.items.length <= maxMembers, 'INVALID_SEQUENCE');
    for (const item of node.items) ignored(item, depth + 1);
    return;
  }
  for (const [, value] of entries(node, 128)) ignored(value, depth + 1);
}
function entries(node, maximum) {
  check(isMap(node) && !node.anchor && !node.tag && node.items.length <= maximum, 'INVALID_DOCUMENT');
  const seen = new Set();
  return node.items.map(({ key, value }) => {
    check(isScalar(key) && !key.anchor && !key.tag && typeof key.value === 'string' &&
      !seen.has(key.value) && !['__proto__', 'constructor', 'prototype', '<<'].includes(key.value), 'INVALID_DOCUMENT');
    seen.add(key.value);
    return [key.value, value];
  });
}
// Bound the amount of structure before allocating the document tree. A byte
// cap alone allows millions of empty flow entries. Quoted text is one token.
function checkComplexity(text) {
  let tokens = 0, flow = 0, indicators = 0;
  for (const token of new Lexer().lex(text)) {
    check(++tokens <= 400000, 'DOCUMENT_TOO_COMPLEX');
    if (token === '[' || token === '{') check(++flow <= 8, 'DOCUMENT_TOO_COMPLEX');
    if (token === ']' || token === '}') check(--flow >= 0, 'INVALID_DOCUMENT');
    if (token === '\n' || token === '\r\n') indicators = 0;
    if (!flow && (token === '-' || token === '?')) check(++indicators <= 8, 'DOCUMENT_TOO_COMPLEX');
  }
}
function document(text) {
  check(!/^%/m.test(text), 'INVALID_DOCUMENT');
  checkComplexity(text);
  // Check uniqueness in plain() using a null-prototype map, before conversion.
  const doc = parseDocument(text, { prettyErrors: false, uniqueKeys: false, resolveKnownTags: false, merge: false });
  check(!doc.errors.length && !doc.warnings.length, 'INVALID_DOCUMENT');
  const root = Object.create(null);
  for (const [key, value] of entries(doc.contents, 128)) {
    if (key === 'proxies' || key === 'proxy-groups') root[key] = plain(value);
    else ignored(value);
  }
  check(Array.isArray(root.proxies) && root.proxies.length && root.proxies.length <= maxNodes, 'INVALID_NODE_COUNT');
  const nodes = root.proxies.map(normalize);
  const groups = root['proxy-groups'] === undefined ? [] : root['proxy-groups'];
  return { nodes, groups: resolveGroups(nodes, groups) };
}

// Indices refer to this exact revision. Never pick a node by first name match.
function resolveGroups(nodes, groups) {
  check(Array.isArray(groups) && groups.length <= maxGroups, 'INVALID_GROUP_COUNT');
  const names = new Map();
  nodes.forEach(({ name }, index) => names.set(name, names.has(name) ? null : { node: index }));
  const result = groups.map((group, index) => {
    fields(group, ['name', 'type', 'proxies']);
    const label = name(group.name);
    check(group.type === 'select', 'UNSUPPORTED_GROUP');
    check(!names.has(label), 'AMBIGUOUS_MEMBER');
    names.set(label, { group: index });
    return { name: label, type: group.type, members: [] };
  });
  let count = 0;
  for (const [i, { proxies }] of groups.entries()) {
    check(Array.isArray(proxies) && proxies.length, 'INVALID_MEMBERS');
    count += proxies.length;
    check(count <= maxMembers, 'INVALID_MEMBERS');
    const seen = new Set();
    for (const ref of proxies) {
      const label = name(ref, true);
      if (builtins.has(label.toUpperCase())) {
        const builtin = label.toUpperCase();
        check(!seen.has(builtin), 'DUPLICATE_MEMBER');
        seen.add(builtin);
        result[i].members.push({ builtin });
        continue;
      }
      check(names.has(label), 'UNKNOWN_MEMBER');
      check(names.get(label), 'AMBIGUOUS_MEMBER');
      check(!seen.has(label), 'DUPLICATE_MEMBER');
      seen.add(label);
      result[i].members.push(names.get(label));
    }
  }
  const visiting = new Set(), done = new Set();
  function visit(i) {
    if (done.has(i)) return;
    check(!visiting.has(i), 'GROUP_CYCLE');
    visiting.add(i);
    for (const member of result[i].members) if (member.group !== undefined) visit(member.group);
    visiting.delete(i);
    done.add(i);
  }
  result.forEach((_, i) => visit(i));
  return result;
}

// Backend only. The returned connection strings contain private material.
export function parseSubscription(input) {
  try {
    check(typeof input === 'string' || input instanceof Uint8Array);
    check(Buffer.byteLength(input) <= maxBytes, 'SUBSCRIPTION_TOO_LARGE');
    const raw = typeof input === 'string' ? input : decode(input);
    const text = raw.trim();
    check(text && !/[\ud800-\udfff]/u.test(text));
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return uriList(text);
    if (/^[a-zA-Z0-9+/=\r\n]+$/.test(text)) return base64List(text);
    return document(raw);
  } catch (error) {
    if (error instanceof Invalid) throw error;
    throw new Invalid('INVALID_SUBSCRIPTION');
  }
}
