const UNKNOWN_DIFFERENCES = Object.freeze({
  identityChanged: null,
  scopeChanged: null,
  targetChanged: null,
});
const EQUAL_DIFFERENCES = Object.freeze({
  identityChanged: false,
  scopeChanged: false,
  targetChanged: false,
});

function decision(status, reason, differences = UNKNOWN_DIFFERENCES) {
  return Object.freeze({
    status,
    reason,
    differences: Object.freeze({ ...differences }),
  });
}

function isRecord(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).sort().join(',') !== [...keys].sort().join(','))
    return false;
  return Object.keys(value).every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && 'value' in descriptor;
  });
}

function proxyValue(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype)
    return null;
  const descriptor = Object.getOwnPropertyDescriptor(value, 'kind');
  if (!descriptor || !('value' in descriptor)) return null;
  const kind = descriptor.value;
  if (kind === 'proxy') {
    if (!isRecord(value, ['kind', 'value']) || typeof value.value !== 'string' || !value.value)
      return null;
    return { kind, value: value.value };
  }
  if (kind === 'inherit' || kind === 'unknown' || kind === 'untracked')
    return isRecord(value, ['kind']) ? { kind } : null;
  return null;
}

function sameValue(left, right) {
  return left.kind === right.kind &&
    (left.kind !== 'proxy' || left.value === right.value);
}

function baseDecision(input, allowDesiredValue = false) {
  const keys = [
    'identity', 'reviewedScope', 'currentScope', 'currentValue',
    'originalValue', 'expectedValue', 'lastAppliedValue',
  ];
  if (allowDesiredValue) keys.push('desiredValue');
  if (!isRecord(input, keys))
    return decision('unknown', 'INVALID_INPUT');

  if (!isRecord(input.identity, ['state', 'selectable']) ||
      !['unique', 'ambiguous', 'missing', 'unknown'].includes(input.identity.state) ||
      typeof input.identity.selectable !== 'boolean' && input.identity.selectable !== null)
    return decision('unknown', 'IDENTITY_UNKNOWN');

  if (input.identity.state === 'ambiguous' ||
      input.identity.state === 'unique' && input.identity.selectable === false)
    return decision('conflict', input.identity.state === 'ambiguous'
      ? 'IDENTITY_AMBIGUOUS' : 'IDENTITY_NOT_SELECTABLE',
    { identityChanged: true, scopeChanged: null, targetChanged: null });
  if (input.identity.state !== 'unique' || input.identity.selectable !== true)
    return decision('unknown', 'IDENTITY_UNKNOWN');

  if (typeof input.reviewedScope !== 'string' || !input.reviewedScope ||
      typeof input.currentScope !== 'string' || !input.currentScope)
    return decision('unknown', 'SCOPE_UNKNOWN',
      { identityChanged: false, scopeChanged: null, targetChanged: null });
  if (input.reviewedScope !== input.currentScope)
    return decision('conflict', 'SCOPE_CHANGED',
      { identityChanged: false, scopeChanged: true, targetChanged: null });

  const current = proxyValue(input.currentValue);
  const original = proxyValue(input.originalValue);
  const expected = proxyValue(input.expectedValue);
  const lastApplied = proxyValue(input.lastAppliedValue);
  if (!current || !original || !expected || !lastApplied)
    return decision('unknown', 'INVALID_VALUE_STATE',
      { identityChanged: false, scopeChanged: false, targetChanged: null });
  if (current.kind === 'unknown')
    return decision('unknown', 'CURRENT_VALUE_UNKNOWN',
      { identityChanged: false, scopeChanged: false, targetChanged: null });
  if (original.kind === 'unknown')
    return decision('unknown', 'ORIGINAL_VALUE_UNKNOWN',
      { identityChanged: false, scopeChanged: false, targetChanged: null });
  if (expected.kind === 'unknown')
    return decision('unknown', 'EXPECTED_VALUE_UNKNOWN',
      { identityChanged: false, scopeChanged: false, targetChanged: null });
  if (lastApplied.kind === 'unknown')
    return decision('unknown', 'LAST_APPLIED_VALUE_UNKNOWN',
      { identityChanged: false, scopeChanged: false, targetChanged: null });

  return { current, original, expected, lastApplied, differences: EQUAL_DIFFERENCES };
}

/**
 * Assess a synthetic binding-change proposal.
 *
 * `reviewedScope` and `currentScope` are opaque fingerprints of the complete
 * normalized, visible provider configuration. Callers are responsible for
 * excluding dynamic observations such as `egress` and for using the same
 * canonicalization on both reads.
 *
 * A `proposed` result only means the state is suitable for presenting a
 * confirmation. It is not a write authorization or a concurrency guarantee.
 */
export function evaluateBindingChange(input) {
  const base = baseDecision(input, true);
  if (base.status) return base;

  const desired = proxyValue(input.desiredValue);
  if (!desired || desired.kind !== 'proxy')
    return decision('unknown', 'DESIRED_VALUE_UNKNOWN',
      { identityChanged: false, scopeChanged: false, targetChanged: null });

  if (!sameValue(base.current, base.expected)) {
    return decision('conflict', 'TARGET_CHANGED',
      { identityChanged: false, scopeChanged: false, targetChanged: true });
  }

  if (sameValue(base.current, desired))
    return decision('already_matches', 'ALREADY_MATCHES', base.differences);
  return decision('proposed', 'CHANGE_REQUIRED',
    { ...base.differences, targetChanged: true });
}

/**
 * Assess a synthetic restore proposal without returning the original proxy.
 */
export function evaluateBindingRestore(input) {
  const base = baseDecision(input);
  if (base.status) return base;

  if (sameValue(base.current, base.original))
    return decision('already_matches', 'ALREADY_RESTORED', base.differences);

  if (base.lastApplied.kind === 'untracked')
    return decision('conflict', 'NO_MANAGED_BINDING',
      { identityChanged: false, scopeChanged: false, targetChanged: null });

  if (!sameValue(base.current, base.expected) ||
      !sameValue(base.expected, base.lastApplied))
    return decision('conflict', 'TARGET_CHANGED',
      { ...base.differences, targetChanged: true });

  return decision('proposed', 'RESTORE_REQUIRED',
    { ...base.differences, targetChanged: true });
}
