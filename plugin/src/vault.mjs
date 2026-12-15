import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

// The key is injected by the backend, never generated on each profile open.
export function vault(key) {
  if (!(key instanceof Uint8Array) || key.byteLength !== 32) throw new Error('KEY_REQUIRED');
  const derive = label => createHmac('sha256', key).update(`magpie-proxy/v1/${label}`).digest();
  const encryption = derive('encryption');
  const identity = derive('identity');
  function encrypt(scope, bytes) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', encryption, iv);
    cipher.setAAD(Buffer.from(scope));
    const data = Buffer.concat([cipher.update(bytes), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]);
  }
  function decrypt(scope, data) {
    try {
      const cipher = createDecipheriv('aes-256-gcm', encryption, data.subarray(0, 12));
      cipher.setAAD(Buffer.from(scope));
      cipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]);
    } catch { throw new Error('PROTECTED_DATA_UNAVAILABLE'); }
  }
  return {
    encrypt, decrypt,
    digest(value) { return createHmac('sha256', identity).update(value).digest('hex'); },
    seal(scope, value) { return encrypt(scope, Buffer.from(value)).toString('base64'); },
    open(scope, encoded) {
      if (typeof encoded !== 'string') throw new Error('PROTECTED_DATA_UNAVAILABLE');
      return decrypt(scope, Buffer.from(encoded, 'base64')).toString('utf8');
    },
    destroy() { encryption.fill(0); identity.fill(0); },
  };
}
