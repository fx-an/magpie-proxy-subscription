import http from 'node:http';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { assertPrivateDirectory, assertPrivateFile } from './filesystem.mjs';

export async function requestPagePairing(path, { scope = 'read' } = {}) {
  if (!['read', 'manage', 'operate'].includes(scope)) throw new Error('INVALID_PAIRING_SCOPE');
  assertPrivateDirectory(dirname(path));
  assertPrivateFile(path, lstatSync(path));
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  let record;
  try {
    const stat = fstatSync(fd);
    assertPrivateFile(path, stat);
    if (stat.size > 1024) throw new Error('INVALID_PAGE_HANDOFF');
    record = JSON.parse(readFileSync(fd, 'utf8'));
  } finally { closeSync(fd); }
  if (record.version !== 1 || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(record.url) ||
      Number(new URL(record.url).port) > 65535 || !/^[A-Za-z0-9_-]{43}$/.test(record.issuer || '') ||
      !/^[A-Za-z0-9_-]{43}$/.test(record.instance || '')) throw new Error('INVALID_PAGE_HANDOFF');
  return new Promise((resolve, reject) => {
    const url = new URL(record.url);
    const req = http.request({ hostname: '127.0.0.1', port: url.port, path: '/internal/pairing',
      method: 'POST', headers: { Authorization: `Bearer ${record.issuer}`,
        ...(scope !== 'read' ? { 'X-MPS-Pairing-Scope': scope } : {}) } }, res => {
      let body = '';
      res.on('data', chunk => {
        body += chunk;
        if (body.length > 1024) res.destroy(new Error('INVALID_PAIRING_RESPONSE'));
      });
      res.on('error', () => reject(new Error('PAIRING_UNAVAILABLE')));
      res.on('end', () => {
        try {
          if (res.statusCode !== 200) throw new Error();
          const data = JSON.parse(body);
          if (!/^[A-Za-z0-9_-]{43}$/.test(data.code || '') ||
              data.instance !== record.instance || data.scope !== scope ||
              !Number.isSafeInteger(data.expires)) throw new Error();
          resolve({ code: data.code, expires: data.expires, scope: data.scope });
        } catch { reject(new Error('PAIRING_UNAVAILABLE')); }
      });
    });
    req.setTimeout(3000, () => req.destroy(new Error('PAIRING_UNAVAILABLE')));
    req.on('error', () => reject(new Error('PAIRING_UNAVAILABLE')));
    req.end();
  });
}
