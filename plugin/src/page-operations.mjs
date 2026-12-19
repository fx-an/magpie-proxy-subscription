// Fixed page commands. No arbitrary store method, filesystem path, API path,
// credential provider or network policy can be selected by page input.
const shapes = {
  'source.add': ['name', 'url'],
  'source.rename': ['generation', 'name', 'source'],
  'source.update': ['generation', 'name', 'source', 'url'],
  'source.delete': ['confirm', 'generation', 'source'],
  'source.import': ['generation', 'input', 'source'],
  'source.refresh': ['generation', 'source'],
  'exit.create': ['name', 'port', 'selected'],
  'exit.replace': ['confirm', 'exit', 'generation', 'selected'],
  'exit.delete': ['confirm', 'exit', 'generation'],
};
const knownErrors = new Set([
  'INVALID_NAME', 'INVALID_SOURCE', 'UNKNOWN_SOURCE', 'STALE_SOURCE', 'SOURCE_IN_USE',
  'INVALID_CATALOG', 'DUPLICATE_NODE', 'INVALID_NODE', 'STALE_REFRESH', 'STORAGE_FAILED',
  'INVALID_PORT', 'PORT_RESERVED', 'STALE_CATALOG', 'UNKNOWN_NODE', 'STALE_EXIT',
  'STOP_REQUIRED', 'EXIT_BOUND', 'PROFILE_CLOSED', 'PROTECTED_DATA_UNAVAILABLE',
  'FETCH_FAILED', 'FETCH_TIMEOUT', 'FETCH_CANCELLED', 'DESTINATION_BLOCKED',
  'REDIRECT_BLOCKED', 'REDIRECT_LIMIT', 'RESPONSE_TOO_LARGE', 'UNSUPPORTED_ENCODING', 'HTTP_FAILED',
  'INVALID_OPERATION', 'OPERATION_CANCELLED',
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
  requireValue(exact(data, shapes[action]));
  if (Object.hasOwn(data, 'generation')) requireValue(generation(data.generation));
  for (const field of ['source', 'exit']) {
    if (Object.hasOwn(data, field)) requireValue(identifier(data[field]));
  }
  if (Object.hasOwn(data, 'name')) requireValue(typeof data.name === 'string' &&
    data.name.trim().length > 0 && data.name.length <= 120);
  if (Object.hasOwn(data, 'url')) requireValue(typeof data.url === 'string' && data.url.length <= 8192);
  if (Object.hasOwn(data, 'confirm')) requireValue(data.confirm === true);
  if (Object.hasOwn(data, 'port')) requireValue(Number.isInteger(data.port) &&
    data.port >= 1024 && data.port <= 65535);
  if (Object.hasOwn(data, 'input')) requireValue(typeof data.input === 'string' &&
    Buffer.byteLength(data.input) > 0 && Buffer.byteLength(data.input) <= 4 * 1024 * 1024);
  if (Object.hasOwn(data, 'selected')) {
    const selected = data.selected;
    requireValue(exact(selected, ['source', 'revision', 'node']) &&
      identifier(selected.source) && identifier(selected.node) && generation(selected.revision));
  }
  return command;
}

export function pageOperationError(error) {
  return knownErrors.has(error?.message) ? error.message : 'OPERATION_FAILED';
}

export function createPageOperations({ store, fetcher } = {}) {
  if (!store || typeof store.view !== 'function' || (fetcher !== undefined && typeof fetcher !== 'function'))
    throw new Error('INVALID_PAGE_OPERATIONS');
  return Object.freeze({
    async execute(command, signal) {
      validatePageOperation(command);
      if (signal?.aborted) throw new Error('OPERATION_CANCELLED');
      const { action, data } = command;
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
