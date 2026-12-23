// Backend-only account operations. The caller supplies an explicitly authorized
// adapter. This module never creates management credentials or starts a proxy.
import { randomBytes } from 'node:crypto';
import { managedBindingValue } from './binding-records.mjs';
import { ERROR_CODES } from './magpie-admin.mjs';

const fail = code => { throw new Error(code); };
const generationOK = value => Number.isSafeInteger(value) && value >= 1;
const same = (a, b) => a.kind === b.kind && (a.kind !== 'proxy' || a.value === b.value);
const observationFields = value => value && Object.fromEntries(
  ['provider', 'identityKind', 'identityKey', 'identity', 'currentScope', 'currentValue']
    .map(key => [key, value[key]]));
function project(row) {
  return Object.freeze({ binding: row.id, generation: row.generation, phase: row.phase,
    needsReview: row.needsReview, exit: row.exitId, pending: Boolean(row.pending),
    originalKind: row.originalValue.kind, currentKind: row.acceptedValue.kind,
    health: 'unverified' });
}

export function createBindingOperations({ store, admin, now = Date.now } = {}) {
  if (!store || !['view', 'material', 'createBinding', 'getBinding', 'findBinding', 'stageBindingChange',
    'stageBindingRestore', 'resolveBindingOperation', 'releaseBinding']
    .every(name => typeof store[name] === 'function') || !admin ||
      !['observe', 'previewProxy', 'saveProxy', 'previewRestore', 'saveRestore']
        .every(name => typeof admin[name] === 'function') || typeof now !== 'function')
    fail('INVALID_BINDING_OPERATIONS');
  const previews = new Map();
  const active = new Set();
  let closed = false, closing;
  function atGeneration(id, generation) {
    if (typeof id !== 'string' || !generationOK(generation)) fail('INVALID_BINDING_OPERATION');
    const row = store.getBinding(id);
    if (row.generation !== generation) fail('STALE_BINDING');
    return row;
  }
  function exitAtGeneration(id, generation) {
    if (typeof id !== 'string' || !generationOK(generation)) fail('INVALID_BINDING_OPERATION');
    const row = store.view().exits.find(row => row.id === id);
    if (!row || row.generation !== generation) fail('STALE_EXIT');
    return row;
  }
  function keepPreview(value) {
    if (closed) fail('BINDING_OPERATIONS_CLOSED');
    for (const [id, preview] of previews) if (preview.expiresAt <= now()) previews.delete(id);
    if (previews.size >= 100) fail('BINDING_PREVIEW_LIMIT');
    const preview = randomBytes(24).toString('base64url');
    previews.set(preview, { ...value, expiresAt: now() + 120000 });
    return Object.freeze({ preview, operation: value.operation,
      ...project(value.row), targetExit: value.exitId ?? value.row.exitId,
      restoresKind: value.operation === 'restore' ? value.row.originalValue.kind : null });
  }
  function result(id, outcome, error = null) {
    return Object.freeze({ ...project(store.getBinding(id)), outcome: outcome.status,
      reason: outcome.reason, error });
  }
  const api = {
    inspect(id) { return project(store.getBinding(id)); },
    async list(signal) {
      if (typeof admin.listAccounts !== 'function') fail('ACCOUNTS_UNAVAILABLE');
      const states = typeof admin.listAccountStates === 'function'
        ? await admin.listAccountStates(signal)
        : (await admin.listAccounts(signal)).map(account => ({ account }));
      return { accounts: states.map(({ account: row, currentValue }) => {
        const binding = (row.readable ?? row.selectable) ? store.findBinding({ provider: row.provider,
          identityKind: row.identityKind, identityKey: row.identityKey }) : null;
        return { ...row, bindingState: binding ? { ...project(binding),
          currentMatches: currentValue ? same(binding.acceptedValue, currentValue) : null } : null };
      }) };
    },
    async observe(target, signal, provider = 'codex') {
      const observed = await admin.observe(target, signal, provider);
      return Object.freeze({ provider: observed.provider, identityKind: observed.identityKind,
        identityKey: observed.identityKey, scope: observed.currentScope,
        currentKind: observed.currentValue.kind, health: 'unverified',
        bindingState: (() => {
          const existing = store.findBinding({ provider: observed.provider,
            identityKind: observed.identityKind, identityKey: observed.identityKey });
          return existing ? project(existing) : null;
        })() });
    },
    async createDraft({ target, exitId, exitGeneration, reviewedScope, provider = 'codex' }, signal) {
      if (signal?.aborted) fail('OPERATION_CANCELLED');
      exitAtGeneration(exitId, exitGeneration);
      const observed = await admin.observe(target, signal, provider);
      if (signal?.aborted) fail('OPERATION_CANCELLED');
      if (observed.currentScope !== reviewedScope) fail('ADMIN_READBACK_CONFLICT');
      exitAtGeneration(exitId, exitGeneration);
      const created = store.createBinding({ provider: observed.provider,
        identityKind: observed.identityKind, identityKey: observed.identityKey, exitId,
        reviewedScope, originalValue: observed.currentValue });
      return project(store.getBinding(created.id));
    },
    async previewChange(id, generation, exitId, exitGeneration, signal) {
      const row = atGeneration(id, generation);
      const exit = exitAtGeneration(exitId, exitGeneration);
      const desired = managedBindingValue(exit.port, store.material(exitId, exitGeneration).auth);
      const observed = await admin.observe(row.identityKey, signal, row.provider);
      const plan = admin.previewProxy(observed, desired);
      return keepPreview({ operation: 'change', row, observed, plan, desired, exitId, exitGeneration });
    },
    async previewRestore(id, generation, signal) {
      const row = atGeneration(id, generation);
      const observed = await admin.observe(row.identityKey, signal, row.provider);
      const plan = admin.previewRestore(observed, row);
      return keepPreview({ operation: 'restore', row, observed, plan });
    },
    async apply(preview, confirm, signal) {
      if (confirm !== true || typeof preview !== 'string') fail('BINDING_CONFIRM_REQUIRED');
      const entry = previews.get(preview);
      if (!entry || entry.expiresAt <= now()) {
        previews.delete(preview);
        fail('BINDING_PREVIEW_EXPIRED');
      }
      previews.delete(preview);
      if (signal?.aborted) fail('OPERATION_CANCELLED');
      const { row, operation, observed, plan } = entry;
      atGeneration(row.id, row.generation);
      if (operation === 'change') exitAtGeneration(entry.exitId, entry.exitGeneration);
      const staged = operation === 'change'
        ? store.stageBindingChange(row.id, row.generation, observationFields(observed), entry.exitId, plan.expectedScope)
        : store.stageBindingRestore(row.id, row.generation, observationFields(observed), plan.expectedScope);
      if (staged.status !== 'applying') return result(row.id, staged);
      let after, failure = null;
      try {
        after = operation === 'change'
          ? await admin.saveProxy(observed, entry.desired, signal)
          : await admin.saveRestore(observed, row, signal);
      } catch (error) {
        failure = ERROR_CODES.has(error?.code) ? error.code : 'ADMIN_UNAVAILABLE';
        if (!signal?.aborted) {
          try { after = await admin.observe(row.identityKey, signal, row.provider); } catch {}
        }
      }
      const resolved = store.resolveBindingOperation(row.id, staged.generation, observationFields(after));
      return result(row.id, resolved, resolved.status === 'confirmed' ? null : failure);
    },
    async reconcile(id, generation, signal) {
      const row = atGeneration(id, generation);
      if (!row.pending) fail('NO_PENDING_BINDING_OPERATION');
      let observed;
      try { observed = await admin.observe(row.identityKey, signal, row.provider); } catch {}
      const outcome = store.resolveBindingOperation(id, generation, observationFields(observed));
      return result(id, outcome);
    },
    async release(id, generation, confirm, signal) {
      if (confirm !== true) fail('BINDING_CONFIRM_REQUIRED');
      const row = atGeneration(id, generation);
      const observed = await admin.observe(row.identityKey, signal, row.provider);
      if (same(observed.currentValue, row.managedValue)) fail('EXIT_STILL_REFERENCED');
      return store.releaseBinding(id, generation, observationFields(observed));
    },
    close() {
      closed = true;
      previews.clear();
      return closing ??= Promise.allSettled([...active]).then(() => undefined);
    },
  };
  const wrapped = { close: api.close, inspect(id) {
    if (closed) fail('BINDING_OPERATIONS_CLOSED');
    return api.inspect(id);
  } };
  for (const [name, operation] of Object.entries(api)) {
    if (name === 'close' || name === 'inspect') continue;
    wrapped[name] = (...args) => {
      if (closed) return Promise.reject(new Error('BINDING_OPERATIONS_CLOSED'));
      const job = operation(...args);
      active.add(job);
      return job.finally(() => active.delete(job));
    };
  }
  return Object.freeze(wrapped);
}
