import { test, expect } from 'bun:test';
import {
  evaluateBindingChange,
  evaluateBindingRestore,
} from '../plugin/src/binding-policy.mjs';

const proxy = value => ({ kind: 'proxy', value });
const inherit = () => ({ kind: 'inherit' });
const unknown = () => ({ kind: 'unknown' });
const untracked = () => ({ kind: 'untracked' });
const identity = (state = 'unique', selectable = true) => ({ state, selectable });

function withExpectedValue(input, overrides) {
  if (!Object.hasOwn(overrides, 'expectedValue')) {
    input.expectedValue = input.lastAppliedValue.kind === 'untracked'
      ? input.originalValue
      : input.lastAppliedValue;
  }
  return input;
}

const changeInput = overrides => withExpectedValue({
  identity: identity(),
  reviewedScope: 'scope-a',
  currentScope: 'scope-a',
  currentValue: inherit(),
  originalValue: inherit(),
  expectedValue: inherit(),
  lastAppliedValue: untracked(),
  desiredValue: proxy('socks5://127.0.0.1:18080'),
  ...overrides,
}, overrides);

const restoreInput = overrides => withExpectedValue({
  identity: identity(),
  reviewedScope: 'scope-a',
  currentScope: 'scope-a',
  currentValue: proxy('socks5://127.0.0.1:18080'),
  originalValue: proxy('http://original.invalid:8080'),
  expectedValue: proxy('socks5://127.0.0.1:18080'),
  lastAppliedValue: proxy('socks5://127.0.0.1:18080'),
  ...overrides,
}, overrides);

test('first binding is proposed only from the reviewed original value', () => {
  expect(evaluateBindingChange(changeInput({}))).toEqual({
    status: 'proposed',
    reason: 'CHANGE_REQUIRED',
    differences: { identityChanged: false, scopeChanged: false, targetChanged: true },
  });
  expect(evaluateBindingChange(changeInput({
    currentValue: proxy('http://external.invalid:8080'),
    originalValue: inherit(),
    expectedValue: inherit(),
  })).reason).toBe('TARGET_CHANGED');
});

test('an already matching first binding does not request a write', () => {
  const target = proxy('socks5://127.0.0.1:18080');
  expect(evaluateBindingChange(changeInput({
    currentValue: target,
    originalValue: target,
    expectedValue: target,
  })).status).toBe('already_matches');
});

test('managed rebinding preserves its original baseline and requires the last applied value', () => {
  const originalValue = proxy('http://original.invalid:8080');
  const lastAppliedValue = proxy('socks5://127.0.0.1:18080');
  const input = changeInput({
    currentValue: lastAppliedValue,
    originalValue,
    expectedValue: lastAppliedValue,
    lastAppliedValue,
    desiredValue: proxy('http://127.0.0.1:18081'),
  });
  const before = structuredClone(input);
  expect(evaluateBindingChange(input).status).toBe('proposed');
  expect(input).toEqual(before);
  const output = JSON.stringify(evaluateBindingChange(input));
  expect(output).not.toContain('original.invalid');
  expect(output).not.toContain('127.0.0.1');
});

test('external target edits conflict even when they happen to match the new desired value', () => {
  expect(evaluateBindingChange(changeInput({
    currentValue: proxy('http://127.0.0.1:18081'),
    originalValue: proxy('http://original.invalid:8080'),
    expectedValue: proxy('socks5://127.0.0.1:18080'),
    lastAppliedValue: proxy('socks5://127.0.0.1:18080'),
    desiredValue: proxy('http://127.0.0.1:18081'),
  })).reason).toBe('TARGET_CHANGED');
});

test('scope changes conflict before a proposal is returned', () => {
  const result = evaluateBindingChange(changeInput({
    currentScope: 'scope-b',
    currentValue: proxy('socks5://127.0.0.1:18080'),
    originalValue: proxy('socks5://127.0.0.1:18080'),
    expectedValue: proxy('socks5://127.0.0.1:18080'),
  }));
  expect(result).toMatchObject({
    status: 'conflict',
    reason: 'SCOPE_CHANGED',
    differences: {
      identityChanged: false,
      scopeChanged: true,
      targetChanged: null,
    },
  });
});

test('ambiguous and unselectable identities conflict while missing identities stay unknown', () => {
  expect(evaluateBindingChange(changeInput({
    identity: identity('ambiguous', false),
  })).reason).toBe('IDENTITY_AMBIGUOUS');
  expect(evaluateBindingChange(changeInput({
    identity: identity('unique', false),
  })).reason).toBe('IDENTITY_NOT_SELECTABLE');
  expect(evaluateBindingChange(changeInput({
    identity: identity('missing', null),
  })).status).toBe('unknown');
});

test('unknown scope and proxy observations never produce a proposal', () => {
  expect(evaluateBindingChange(changeInput({
    reviewedScope: '',
  }))).toMatchObject({
    status: 'unknown',
    reason: 'SCOPE_UNKNOWN',
    differences: { scopeChanged: null, targetChanged: null },
  });
  expect(evaluateBindingChange(changeInput({
    currentValue: unknown(),
  })).reason).toBe('CURRENT_VALUE_UNKNOWN');
  expect(evaluateBindingChange(changeInput({
    originalValue: unknown(),
  })).reason).toBe('ORIGINAL_VALUE_UNKNOWN');
  expect(evaluateBindingChange(changeInput({
    expectedValue: inherit(),
    lastAppliedValue: unknown(),
  })).reason).toBe('LAST_APPLIED_VALUE_UNKNOWN');
});

test('restore proposes the original value only while the target remains plugin-owned', () => {
  expect(evaluateBindingRestore(restoreInput({}))).toMatchObject({
    status: 'proposed',
    reason: 'RESTORE_REQUIRED',
    differences: { targetChanged: true },
  });
});

test('restore supports returning to inherited provider behavior', () => {
  expect(evaluateBindingRestore(restoreInput({
    currentValue: proxy('socks5://127.0.0.1:18080'),
    originalValue: inherit(),
  })).status).toBe('proposed');
});

test('restore already satisfied is a no-op even if the old applied value remains recorded', () => {
  expect(evaluateBindingRestore(restoreInput({
    currentValue: proxy('http://original.invalid:8080'),
  })).status).toBe('already_matches');
});

test('restore rejects external target and full-scope changes', () => {
  expect(evaluateBindingRestore(restoreInput({
    currentValue: proxy('http://external.invalid:8080'),
  })).reason).toBe('TARGET_CHANGED');
  expect(evaluateBindingRestore(restoreInput({
    currentScope: 'scope-b',
  })).reason).toBe('SCOPE_CHANGED');
});

test('restore without a managed baseline or known original value cannot proceed', () => {
  expect(evaluateBindingRestore(restoreInput({
    lastAppliedValue: untracked(),
    expectedValue: proxy('socks5://127.0.0.1:18080'),
  })).reason).toBe('NO_MANAGED_BINDING');
  expect(evaluateBindingRestore(restoreInput({
    originalValue: unknown(),
  })).status).toBe('unknown');
});

test('malformed values are rejected as unknown and input getters are not invoked', () => {
  expect(evaluateBindingChange(changeInput({
    desiredValue: inherit(),
  })).reason).toBe('DESIRED_VALUE_UNKNOWN');

  let getterCalls = 0;
  const input = changeInput({});
  Object.defineProperty(input, 'desiredValue', {
    enumerable: true,
    get() { getterCalls += 1; return proxy('secret'); },
  });
  expect(evaluateBindingChange(input).reason).toBe('INVALID_INPUT');
  expect(getterCalls).toBe(0);

  const currentValue = {};
  Object.defineProperty(currentValue, 'kind', {
    enumerable: true,
    get() { getterCalls += 1; return 'proxy'; },
  });
  expect(evaluateBindingChange(changeInput({ currentValue })).reason).toBe('INVALID_VALUE_STATE');
  expect(getterCalls).toBe(0);
});
