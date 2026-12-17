const PHASES = new Set(['draft', 'applying', 'configObserved', 'restored', 'conflict', 'unknown']);
const VALUE_KINDS = new Set(['proxy', 'inherit', 'unknown', 'untracked']);
const OPERATIONS = new Set(['change', 'restore']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function fail(code) { throw new Error(code); }

function plain(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).sort().join(',') === [...keys].sort().join(',') &&
    Object.keys(value).every(key => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor && 'value' in descriptor;
    });
}

export function bindingValue(value, allowedKinds = VALUE_KINDS) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype) return null;
  const kind = Object.getOwnPropertyDescriptor(value, 'kind')?.value;
  if (!allowedKinds.has(kind)) return null;
  if (kind === 'proxy') {
    if (!plain(value, ['kind', 'value']) || typeof value.value !== 'string' ||
        !value.value || Buffer.byteLength(value.value) > 4096) return null;
    return { kind, value: value.value };
  }
  return plain(value, ['kind']) ? { kind } : null;
}

function identityParts(value) {
  if (!plain(value, ['provider', 'identityKind', 'identityKey']) ||
      typeof value.provider !== 'string' || !value.provider.trim() || value.provider.length > 128 ||
      typeof value.identityKind !== 'string' || !value.identityKind.trim() || value.identityKind.length > 128 ||
      typeof value.identityKey !== 'string' || !value.identityKey || Buffer.byteLength(value.identityKey) > 1024 ||
      /[\u0000-\u001f\u007f]/.test(value.provider + value.identityKind + value.identityKey))
    fail('INVALID_BINDING_IDENTITY');
  return {
    provider: value.provider,
    identityKind: value.identityKind,
    identityKey: value.identityKey,
  };
}

export function bindingIdentityDigest(secrets, identity) {
  const normalized = identityParts(identity);
  return secrets.digest(JSON.stringify([
    'account-binding/v1',
    normalized.provider,
    normalized.identityKind,
    normalized.identityKey,
  ]));
}

function scope(value) {
  if (typeof value !== 'string' || !value || value.length > 256 ||
      /[\u0000-\u001f\u007f]/.test(value)) fail('INVALID_BINDING_SCOPE');
  return value;
}

export function managedBindingValue(port, auth) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 ||
      typeof auth !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(auth))
    fail('BINDING_DATA_INVALID');
  return { kind: 'proxy', value: `http://magpie:${auth}@127.0.0.1:${port}` };
}

function pendingOperation(value) {
  if (value === null) return null;
  const keys = [
    'operation', 'operationId', 'exitId', 'beforeScope', 'beforeValue', 'expectedScope',
    'desiredValue',
  ];
  if (!plain(value, keys) || !OPERATIONS.has(value.operation) ||
      typeof value.operationId !== 'string' || !UUID.test(value.operationId) ||
      typeof value.exitId !== 'string' || !UUID.test(value.exitId))
    fail('INVALID_BINDING_OPERATION');
  const beforeValue = bindingValue(value.beforeValue, new Set(['proxy', 'inherit']));
  const desiredValue = bindingValue(value.desiredValue, new Set(['proxy', 'inherit']));
  if (!beforeValue || !desiredValue) fail('INVALID_BINDING_OPERATION');
  return {
    operation: value.operation,
    operationId: value.operationId,
    exitId: value.exitId,
    beforeScope: scope(value.beforeScope),
    beforeValue,
    expectedScope: scope(value.expectedScope),
    desiredValue,
  };
}

export function validateBindingPayload(value) {
  const keys = [
    'provider', 'identityKind', 'identityKey', 'exitId', 'reviewedScope',
    'originalValue', 'acceptedValue', 'lastAppliedValue', 'managedValue', 'pending',
  ];
  if (!plain(value, keys)) fail('INVALID_BINDING_DATA');
  const identity = identityParts({
    provider: value.provider,
    identityKind: value.identityKind,
    identityKey: value.identityKey,
  });
  if (typeof value.exitId !== 'string' || !value.exitId || value.exitId.length > 120)
    fail('INVALID_BINDING_DATA');
  const originalValue = bindingValue(value.originalValue, new Set(['proxy', 'inherit', 'unknown']));
  const acceptedValue = bindingValue(value.acceptedValue, new Set(['proxy', 'inherit']));
  const lastAppliedValue = bindingValue(value.lastAppliedValue);
  const managedValue = bindingValue(value.managedValue, new Set(['proxy']));
  if (!originalValue || !acceptedValue || !lastAppliedValue || !managedValue)
    fail('INVALID_BINDING_DATA');
  const pending = pendingOperation(value.pending);
  const reviewedScope = scope(value.reviewedScope);
  return {
    ...identity,
    exitId: value.exitId,
    reviewedScope,
    originalValue,
    acceptedValue,
    lastAppliedValue,
    managedValue,
    pending,
  };
}

export function sealBindingPayload(secrets, id, value) {
  const validated = validateBindingPayload(value);
  return secrets.seal(`binding/${id}/v1`, JSON.stringify(validated));
}

export function openBindingPayload(secrets, id, encoded) {
  let value;
  try { value = JSON.parse(secrets.open(`binding/${id}/v1`, encoded)); }
  catch (error) {
    if (error?.message === 'PROTECTED_DATA_UNAVAILABLE') throw error;
    fail('BINDING_DATA_INVALID');
  }
  return validateBindingPayload(value);
}

export function decodeBindingRow(secrets, row) {
  if (!row || typeof row.id !== 'string' || !UUID.test(row.id) ||
      !Number.isSafeInteger(row.generation) || row.generation < 1 ||
      !PHASES.has(row.phase) || (row.needs_review !== 0 && row.needs_review !== 1))
    fail('BINDING_DATA_INVALID');
  const payload = openBindingPayload(secrets, row.id, row.payload);
  const sameValue = (left, right) => left.kind === right.kind &&
    (left.kind !== 'proxy' || left.value === right.value);
  if (payload.exitId !== row.exit_id ||
      row.pending_exit_id !== (payload.pending?.exitId ?? null) ||
      bindingIdentityDigest(secrets, {
        provider: payload.provider,
        identityKind: payload.identityKind,
        identityKey: payload.identityKey,
      }) !== row.identity_digest ||
      row.phase === 'applying' && !payload.pending ||
      ['draft', 'configObserved', 'restored'].includes(row.phase) && payload.pending ||
      ['unknown'].includes(row.phase) && !payload.pending ||
      payload.pending?.operation === 'restore' &&
        (payload.pending.exitId !== payload.exitId ||
          !sameValue(payload.pending.desiredValue, payload.originalValue)) ||
      row.phase === 'conflict' && !row.needs_review ||
      row.phase === 'draft' && (
        payload.lastAppliedValue.kind !== 'untracked' ||
        !sameValue(payload.acceptedValue, payload.originalValue)
      ) ||
      ['configObserved', 'restored'].includes(row.phase) &&
        !['proxy', 'inherit'].includes(payload.acceptedValue.kind) ||
      row.phase === 'restored' &&
        !sameValue(payload.acceptedValue, payload.originalValue))
    fail('BINDING_DATA_INVALID');
  return {
    id: row.id,
    identityDigest: row.identity_digest,
    generation: row.generation,
    phase: row.phase,
    needsReview: Boolean(row.needs_review),
    ...payload,
  };
}

export function bindingPhaseIsValid(value) {
  return PHASES.has(value);
}
