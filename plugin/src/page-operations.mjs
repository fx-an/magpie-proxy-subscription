// Fixed page commands. No arbitrary store method, filesystem path, API path,
// credential provider or network policy can be selected by page input.
import { randomInt } from 'node:crypto';
import { createServer } from 'node:net';
import { subscriptionErrorCodes } from './subscription.mjs';
const shapes = {
  'default.check': [],
  'default.set': ['confirm', 'exit', 'exitGeneration', 'generation'],
  'default.restore': ['confirm', 'generation'],
  'default.reconcile': ['generation'],
  'default.release': ['confirm', 'generation'],
  'source.add': ['name', 'url'],
  'source.rename': ['generation', 'name', 'source'],
  'source.update': ['generation', 'name', 'source', 'url'],
  'source.delete': ['confirm', 'generation', 'source'],
  'source.import': ['generation', 'input', 'source'],
  'source.refresh': ['generation', 'source'],
  'exit.create': ['name', 'port', 'selected'],
  'proxy.create': ['selected'],
  'exit.replace': ['confirm', 'exit', 'generation', 'selected'],
  'exit.delete': ['confirm', 'exit', 'generation'],
  'core.import': ['archive', 'confirm'],
  'core.download': ['confirm'],
  'core.activate': ['artifact', 'confirm', 'generation'],
  'exit.enable': ['confirm', 'exit', 'generation'],
  'exit.disable': ['confirm', 'exit', 'generation'],
  'exit.switch': ['confirm', 'exit', 'generation', 'selected'],
  'source.schedule': ['generation', 'intervalMs', 'source'],
  'schedule.start': ['confirm'],
  'schedule.stop': ['confirm'],
  'runtime.reset': ['confirm'],
  'node.test': ['selected'],
  'node.batch': ['selected'],
  'exit.test': ['exit', 'generation'],
  'account.observe': ['target'],
  'account.list': [],
  'binding.create': ['exit', 'exitGeneration', 'reviewedScope', 'target'],
  'binding.previewChange': ['binding', 'exit', 'exitGeneration', 'generation'],
  'binding.previewRestore': ['binding', 'generation'],
  'binding.apply': ['confirm', 'preview'],
  'binding.reconcile': ['binding', 'generation'],
  'binding.release': ['binding', 'confirm', 'generation'],
};
const operating = new Set(['node.test', 'node.batch', 'exit.test', 'core.import', 'core.download', 'core.activate', 'exit.enable', 'exit.disable', 'exit.switch',
  'source.schedule', 'schedule.start', 'schedule.stop', 'runtime.reset']);
export const requiresOperatingScope = action => operating.has(action) || action.startsWith('default.');
export const requiresAccountScope = action => action.startsWith('account.') || action.startsWith('binding.');
const knownErrors = new Set([
  'DEFAULT_PROXY_UNAVAILABLE', 'DEFAULT_PROXY_CONFLICT', 'DEFAULT_PROXY_IN_USE', 'DEFAULT_PROXY_RUNTIME_FAILED',
  'DEFAULT_PROXY_REVIEW_REQUIRED', 'DEFAULT_PROXY_ALREADY_SET', 'STALE_DEFAULT_PROXY',
  'DEFAULT_PROXY_NOT_APPLIED',
  ...subscriptionErrorCodes,
  'INVALID_NAME', 'INVALID_SOURCE', 'UNKNOWN_SOURCE', 'STALE_SOURCE', 'SOURCE_IN_USE',
  'INVALID_CATALOG', 'DUPLICATE_NODE', 'INVALID_NODE', 'STALE_REFRESH', 'STORAGE_FAILED', 'UNKNOWN_GROUP',
  'INVALID_PORT', 'PORT_RESERVED', 'STALE_CATALOG', 'UNKNOWN_NODE', 'STALE_EXIT',
  'STOP_REQUIRED', 'EXIT_LIMIT', 'EXIT_BOUND', 'PROFILE_CLOSED', 'PROTECTED_DATA_UNAVAILABLE',
  'FETCH_FAILED', 'FETCH_TIMEOUT', 'FETCH_CANCELLED', 'DESTINATION_BLOCKED',
  'REDIRECT_BLOCKED', 'REDIRECT_LIMIT', 'RESPONSE_TOO_LARGE', 'UNSUPPORTED_ENCODING', 'HTTP_FAILED',
  'INVALID_OPERATION', 'OPERATION_CANCELLED',
  'TEST_CANCELLED', 'TEST_TIMEOUT', 'TEST_CONNECTION_FAILED', 'TEST_TLS_FAILED', 'TEST_RESPONSE_INVALID', 'TEST_CONFIG_FAILED',
  'RUNTIME_CLEANUP_FAILED',
  'RUNTIME_NOT_RUNNING', 'NO_ACTIVE_CORE',
  'RUNTIME_UNAVAILABLE', 'INVALID_CORE_ARCHIVE', 'CORE_IMPORT_FAILED', 'CORE_INSTALLATION_DAMAGED',
  'CORE_DOWNLOAD_FAILED', 'CORE_DOWNLOAD_TIMEOUT', 'CORE_DOWNLOAD_CANCELLED', 'CORE_DOWNLOAD_BLOCKED',
  'UNKNOWN_CORE_ARTIFACT', 'FOREIGN_CORE_ARTIFACT', 'STALE_CORE_SELECTION', 'INVALID_CORE_REGISTRY',
  'UNSUPPORTED_CORE', 'RUNTIME_CLOSED', 'RUNTIME_OWNER_UNAVAILABLE', 'RUNTIME_INTERRUPTED',
  'SCHEDULER_RUNNING', 'INVALID_REFRESH_INTERVAL',
  'ACCOUNTS_UNAVAILABLE', 'INVALID_BINDING_OPERATION', 'BINDING_CONFIRM_REQUIRED',
  'BINDING_PREVIEW_EXPIRED', 'BINDING_PREVIEW_LIMIT', 'BINDING_OPERATIONS_CLOSED',
  'STALE_BINDING', 'UNKNOWN_BINDING', 'BINDING_EXISTS', 'EXIT_STILL_REFERENCED',
  'NO_PENDING_BINDING_OPERATION', 'BINDING_RELEASE_BLOCKED',
  'ADMIN_UNAVAILABLE', 'ADMIN_UNAUTHORIZED', 'ADMIN_FORBIDDEN', 'ADMIN_BAD_RESPONSE',
  'ADMIN_TIMEOUT', 'ADMIN_PROVIDER_NOT_FOUND', 'ADMIN_IDENTITY_UNKNOWN',
  'ADMIN_IDENTITY_AMBIGUOUS', 'ADMIN_UNSUPPORTED_DTO', 'ADMIN_SAVE_REJECTED', 'ADMIN_READBACK_CONFLICT',
]);
function requireValue(ok) { if (!ok) throw new Error('INVALID_OPERATION'); }
const record = value => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) => record(value) &&
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const generation = value => Number.isSafeInteger(value) && value >= 1;

export function validatePageOperation(command) {
  requireValue(exact(command, ['operation', 'action', 'data']) &&
    typeof command.operation === 'string' && /^[a-f0-9]{32}$/.test(command.operation) &&
    typeof command.action === 'string' && Object.hasOwn(shapes, command.action));
  const { action, data } = command;
  const explicitProvider = ['account.observe', 'binding.create'].includes(action) &&
    record(data) && Object.hasOwn(data, 'provider');
  const explicitGroup = ['node.test', 'node.batch'].includes(action) && record(data) && Object.hasOwn(data, 'group');
  requireValue(exact(data, [...shapes[action], ...(explicitProvider ? ['provider'] : []), ...(explicitGroup ? ['group'] : [])]));
  if (explicitGroup) requireValue(Number.isInteger(data.group) && data.group >= 0 && data.group < 256);
  if (explicitProvider) requireValue(typeof data.provider === 'string' &&
    /^[A-Za-z0-9._-]{1,128}$/.test(data.provider));
  if (Object.hasOwn(data, 'generation')) requireValue(generation(data.generation) ||
    (action === 'core.activate' || action === 'default.set') && data.generation === 0);
  for (const field of ['source', 'exit', 'binding']) {
    if (Object.hasOwn(data, field)) requireValue(identifier(data[field]));
  }
  if (Object.hasOwn(data, 'name')) requireValue(typeof data.name === 'string' &&
    (data.name === '' && action.startsWith('source.') || data.name.trim().length > 0) && data.name.length <= 120);
  if (Object.hasOwn(data, 'url')) requireValue(typeof data.url === 'string' && data.url.length <= 8192);
  if (Object.hasOwn(data, 'confirm')) requireValue(data.confirm === true);
  if (Object.hasOwn(data, 'port')) requireValue(Number.isInteger(data.port) &&
    data.port >= 1024 && data.port <= 65535);
  if (Object.hasOwn(data, 'input')) requireValue(typeof data.input === 'string' &&
    Buffer.byteLength(data.input) > 0 && Buffer.byteLength(data.input) <= 4 * 1024 * 1024);
  if (Object.hasOwn(data, 'selected')) {
    const selections = action === 'node.batch' ? data.selected : [data.selected];
    requireValue(Array.isArray(selections) && selections.length >= 1 && selections.length <= (action === 'node.batch' ? 5000 : 1));
    for (const selected of selections) requireValue(exact(selected, ['source', 'revision', 'node']) &&
      identifier(selected.source) && identifier(selected.node) && generation(selected.revision));
    if (action === 'node.batch') requireValue(new Set(selections.map(row => row.node)).size === selections.length &&
      selections.every(row => row.source === selections[0].source && row.revision === selections[0].revision));
  }
  if (Object.hasOwn(data, 'artifact')) requireValue(typeof data.artifact === 'string' &&
    /^[A-Za-z0-9._-]{1,128}$/.test(data.artifact));
  if (Object.hasOwn(data, 'archive')) requireValue(typeof data.archive === 'string' &&
    data.archive.length > 0 && data.archive.length <= 31 * 1024 * 1024 &&
    data.archive.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(data.archive));
  if (Object.hasOwn(data, 'intervalMs')) requireValue(Number.isInteger(data.intervalMs) &&
    (data.intervalMs === 0 || data.intervalMs >= 60000 && data.intervalMs <= 604800000));
  if (Object.hasOwn(data, 'target')) requireValue(typeof data.target === 'string' &&
    data.target.trim().length > 0 && data.target.length <= 512 && !/[\u0000-\u001f\u007f]/.test(data.target));
  if (Object.hasOwn(data, 'exitGeneration')) requireValue(generation(data.exitGeneration));
  if (Object.hasOwn(data, 'reviewedScope')) requireValue(typeof data.reviewedScope === 'string' &&
    /^[a-f0-9]{64}$/.test(data.reviewedScope));
  if (Object.hasOwn(data, 'preview')) requireValue(typeof data.preview === 'string' &&
    /^[A-Za-z0-9_-]{32}$/.test(data.preview));
  return command;
}

export function pageOperationError(error) {
  return knownErrors.has(error?.message) ? error.message : 'OPERATION_FAILED';
}

export function createPageOperations({ store, fetcher, backend, bindings } = {}) {
  if (!store || typeof store.view !== 'function' || (fetcher !== undefined && typeof fetcher !== 'function'))
    throw new Error('INVALID_PAGE_OPERATIONS');
  return Object.freeze({
    async execute(command, signal, publish) {
      validatePageOperation(command);
      if (signal?.aborted) throw new Error('OPERATION_CANCELLED');
      const { action, data } = command;
      if (requiresAccountScope(action)) {
        if (!bindings) throw new Error('ACCOUNTS_UNAVAILABLE');
        let result;
        switch (action) {
          case 'account.list': result = await bindings.list(signal); break;
          case 'account.observe': result = await bindings.observe(data.target, signal, data.provider); break;
          case 'binding.create': result = await bindings.createDraft({ target: data.target,
            exitId: data.exit, exitGeneration: data.exitGeneration, reviewedScope: data.reviewedScope,
            ...(data.provider ? { provider: data.provider } : {}) }, signal); break;
          case 'binding.previewChange': result = await bindings.previewChange(data.binding, data.generation,
            data.exit, data.exitGeneration, signal); break;
          case 'binding.previewRestore': result = await bindings.previewRestore(data.binding, data.generation, signal); break;
          case 'binding.apply': result = await bindings.apply(data.preview, data.confirm, signal); break;
          case 'binding.reconcile': result = await bindings.reconcile(data.binding, data.generation, signal); break;
          case 'binding.release': result = await bindings.release(data.binding, data.generation, data.confirm, signal); break;
        }
        return { ...result, id: result.binding ?? data.binding ?? result.identityKey ?? 'binding' };
      }
      if (requiresOperatingScope(action)) {
        if (!backend) throw new Error('RUNTIME_UNAVAILABLE');
        return backend.execute(action, data, signal, publish);
      }
      switch (action) {
        case 'source.add':
          return { id: store.addSource(data.name, data.url) };
        case 'source.rename':
          store.updateSource(data.source, data.generation, data.name, store.sourceURL(data.source));
          return { id: data.source };
        case 'source.update':
          store.updateSource(data.source, data.generation, data.name, data.url);
          return { id: data.source };
        case 'source.delete':
          store.removeSource(data.source, data.generation);
          return { id: data.source };
        case 'source.import': {
          const ticket = store.beginRefresh(data.source, data.generation);
          return { id: data.source, revision: store.publishSubscription(ticket, data.input) };
        }
        case 'source.refresh': {
          const revision = await store.refreshSource(data.source, {
            generation: data.generation, timeoutMs: 15000, signal,
          }, fetcher);
          return { id: data.source, revision };
        }
        case 'exit.create':
          return { id: store.createExit(data.name, data.selected, data.port) };
        case 'proxy.create': {
          const existing = store.view().exits.find(row => row.source === data.selected.source &&
            row.revision === data.selected.revision && row.node === data.selected.node && !row.needsReview);
          if (existing) return { id: existing.id };
          const node = store.view().nodes.find(row => row.source === data.selected.source &&
            row.revision === data.selected.revision && row.id === data.selected.node);
          if (!node) throw new Error('STALE_CATALOG');
          for (let attempt = 0; attempt < 128; attempt++) {
            if (signal?.aborted) throw new Error('OPERATION_CANCELLED');
            const port = randomInt(20000, 60000), server = createServer(socket => socket.destroy());
            const available = await new Promise((resolve, reject) => {
              server.once('error', error => error.code === 'EADDRINUSE' ? resolve(false) : reject(error));
              server.listen(port, '127.0.0.1', () => server.close(error => error ? reject(error) : resolve(true)));
            });
            if (!available) continue;
            if (signal?.aborted) throw new Error('OPERATION_CANCELLED');
            try { return { id: store.createExit(node.name.slice(0, 120), data.selected, port) }; }
            catch (error) { if (error.message !== 'PORT_RESERVED') throw error; }
          }
          throw new Error('PORT_RESERVED');
        }
        case 'exit.replace':
          store.replaceSnapshot(data.exit, data.generation, data.selected);
          return { id: data.exit };
        case 'exit.delete':
          store.retireUnbound(data.exit, data.generation);
          return { id: data.exit };
      }
      throw new Error('INVALID_OPERATION');
    },
  });
}
