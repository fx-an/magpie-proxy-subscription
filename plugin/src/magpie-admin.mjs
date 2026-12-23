import { createHash } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

const MAX_BYTES = 8 * 1024 * 1024;
const ERROR_CODES = new Set([
  'ADMIN_UNAVAILABLE', 'ADMIN_UNAUTHORIZED', 'ADMIN_FORBIDDEN', 'ADMIN_BAD_RESPONSE',
  'ADMIN_TIMEOUT', 'ADMIN_PROVIDER_NOT_FOUND', 'ADMIN_IDENTITY_UNKNOWN',
  'ADMIN_IDENTITY_AMBIGUOUS', 'ADMIN_UNSUPPORTED_DTO', 'ADMIN_SAVE_REJECTED',
  'ADMIN_READBACK_CONFLICT',
]);
const knownObserved = new Set([
  'id', 'name', 'icon', 'preset', 'host', 'chat', 'responses', 'anthropic', 'gemini',
  'unlisted', 'noModels', 'bestInFamily', 'freeOnly',
  'decide', 'catalog', 'website', 'keysUrl', 'headers', 'extraBody', 'replyHeaders',
  'passHeaders', 'baseAPI', 'hideWords', 'searches', 'cline', 'pinUpstream',
  'unredacted', 'countFree', 'billing', 'billingKind', 'insecureTLS', 'streamOnly',
  'takesInsecureTLS', 'http1', 'takesHTTP1', 'clientCert', 'clientKey', 'serverCA',
  'takesClientCert', 'serverPin', 'resolve', 'takesResolve', 'addresses',
  'takesAddresses', 'takesServerPin', 'socket', 'takesSocket', 'limitRestOff',
  'takesLimitRestOff', 'limitRestCap', 'retryInPlaceOff', 'upstreamProviders',
  'imageFilesOff', 'takesImageFiles', 'nativeFetch', 'takesNativeFetch', 'flex',
  'takesFlex', 'takesCheckin', 'nativeCompaction', 'carriesCompaction',
  'passUserAgent', 'ownClient', 'passErrors', 'takesPassErrors', 'streamOff',
  'authHeader', 'bothAuth', 'proxy', 'accountProxies', 'accountModels',
  'accountModelsAll', 'accountModelsSeen', 'accountCaps', 'accountCapsPermille',
  'accountWindowCaps', 'accountWindowCapsPermille', 'accountWindowAmounts',
  'accountNames', 'accountSeats', 'accountUsers', 'balanceURL', 'balancePath',
  'balanceMethod', 'quotaGroups', 'noBalanceProbe', 'balanceFound',
  'balanceFoundField', 'balanceQuery', 'balanceProbe', 'auto', 'noAPI', 'same',
  'merge', 'kind', 'inputs', 'maker', 'route', 'local', 'released', 'system',
  'tier', 'canFast', 'canUltra', 'upstream', 'effortBy', 'listedEfforts',
  'override', 'fastOffered', 'offers', 'vendor', 'ids', 'desktop', 'disabled',
  'price', 'list', 'remoteList', 'listedOutput', 'keys', 'keyCount', 'account',
  'chosen', 'keyList', 'move', 'egress', 'fetched', 'models', 'exposed', 'draws',
  'drawIds', 'drawNames', 'drawPicks', 'transcribeIds', 'audioNames', 'agents',
  'apiModels', 'off', 'maxConcurrency', 'maxAccounts', 'recent', 'routing',
  'affinity', 'autoSwitch', 'signInMoves', 'sponsored', 'ready', 'edited',
  'provider', 'idToken', 'fallback', 'key', 'balanceToken', 'replayReasoning', 'socketDefault',
  'iconFrom', 'balanceUndetected', 'takesOwnBalance', 'modelsURL', 'mediaURL', 'mediaAPI',
  'listOff', 'takesListOff', 'takesModelHeaders', 'picksUpstream', 'decideAPIKind',
  'keyBalanceAuth', 'keyAccessKey', 'stepPlan', 'qianwenPlan', 'opencodeAccount',
  'qianfanPlan', 'zhipuTeam', 'accessKey', 'vertex', 'modelTest', 'testsAs', 'testPicks',
  'decideTest', 'marksKinds', 'deciders', 'anonKey', 'speaks', 'sink', 'useFirst',
  'noStandIn', 'keepLogin', 'keepLoginAs', 'switchOnly', 'isolated', 'keptTo',
  'restartApp', 'agyWait', 'self', 'keepSelf', 'thisDevice', 'libraryMCP',
  'libraryShared', 'libraryNote', 'connectAgents', 'remoteUpdate', 'capStop',
  'capCareful', 'pluginConcurrency', 'pluginAccounts', 'accountConcurrency',
  'accountWeights', 'queueLimit', 'queueWait', 'noQueue', 'firstToken', 'maxRPM',
  'maxSessions', 'maxImages', 'imageSide', 'rateWindows', 'rateNow', 'keyPriceRates',
  'topUpRate', 'rateReadHours', 'keyGroupRates', 'keyRateFactors', 'endpointPriceRates',
  'rateEndpoints', 'agentAccounts', 'agentChoices', 'priceRate', 'hiddenDrawers',
  'retrieval', 'embedIds', 'rerankIds', 'speechIds', 'hiddenApiModels', 'filmIds',
  'hiddenVideomakers', 'mediaKinds', 'groups', 'keptBy', 'offUntil', 'contexts',
  'outputs', 'compacts', 'listError', 'proxyGone', 'accountRests', 'budgets', 'servedCheck',
]);
const nativeProviders = new Set(['codex', 'claude', 'gemini', 'copilot', 'chatgpt-api']);
const providerID = value => typeof value === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(value);
const error = code => Object.assign(new Error(code), { code });
const record = value => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (record(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
const safeJSON = value => JSON.stringify(canonical(value));
const scopeHash = value => createHash('sha256').update(safeJSON(value)).digest('hex');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function parseLoopback(value) {
  let url;
  try { url = new URL(value); } catch { throw error('ADMIN_UNAVAILABLE'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.hash || url.search || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    throw error('ADMIN_UNAVAILABLE');
  return url;
}

function requestJSON(url, { method = 'GET', token, body, signal, timeoutMs = 15000 } = {}) {
  const parsed = parseLoopback(url);
  const transport = parsed.protocol === 'https:' ? https : http;
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    let settled = false;
    let req;
    const finish = (failure, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      failure ? reject(failure) : resolve(result);
    };
    const abort = () => {
      finish(error('ADMIN_TIMEOUT'));
      req?.destroy();
    };
    const timer = setTimeout(abort, timeoutMs);
    req = transport.request({ hostname: parsed.hostname.replace(/^\[|\]$/g, ''), port: parsed.port,
      path: `${parsed.pathname}${parsed.search}`, method, headers: {
        Accept: 'application/json', Authorization: `Bearer ${token}`,
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
      }, rejectUnauthorized: true }, response => {
      let size = 0;
      const chunks = [];
      response.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_BYTES) { finish(error('ADMIN_BAD_RESPONSE')); req.destroy(); }
        else chunks.push(chunk);
      });
      response.on('error', () => finish(error('ADMIN_UNAVAILABLE')));
      response.on('end', () => {
        if (settled) return;
        let value;
        try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return finish(error('ADMIN_BAD_RESPONSE')); }
        if (response.statusCode === 401) return finish(error('ADMIN_UNAUTHORIZED'));
        if (response.statusCode === 403) return finish(error('ADMIN_FORBIDDEN'));
        if (response.statusCode < 200 || response.statusCode >= 300) {
          return finish(error(method === 'POST' && parsed.pathname.endsWith('/provider/save')
            ? 'ADMIN_SAVE_REJECTED' : 'ADMIN_BAD_RESPONSE'));
        }
        finish(null, value);
      });
    });
    req.on('error', () => finish(error('ADMIN_UNAVAILABLE')));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) return abort();
    if (payload) req.write(payload);
    req.end();
  });
}

function accountKey(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value))
    throw error('ADMIN_IDENTITY_UNKNOWN');
  return value.toLowerCase().trim();
}

function providerList(value) {
  const list = Array.isArray(value) ? value : value?.providers;
  if (!Array.isArray(list) || list.length > 512 || !list.every(record)) throw error('ADMIN_BAD_RESPONSE');
  return list;
}

function locateProvider(raw, email, id, { readOnly = false } = {}) {
  if (!providerID(id)) throw error('ADMIN_PROVIDER_NOT_FOUND');
  const providers = providerList(raw);
  const matchesByProvider = providers.filter(row => row.id === id);
  if (matchesByProvider.length > 1) throw error('ADMIN_UNSUPPORTED_DTO');
  const provider = matchesByProvider[0];
  if (!provider || !record(provider)) throw error('ADMIN_PROVIDER_NOT_FOUND');
  if (!readOnly) {
    const unexpected = Object.keys(provider).filter(key => !knownObserved.has(key));
    if (unexpected.length) throw error('ADMIN_UNSUPPORTED_DTO');
    // ReplayReasoning is preserved when omitted from save (v0.1.6991).
    // StreamOnly is also preserved by the pointer-based save handler in
    // official v0.1.7053 internal/gui/providers.go. SocketDefault is derived.
    for (const field of ['replayReasoning', 'socketDefault', 'streamOnly'])
      if (Object.hasOwn(provider, field) && typeof provider[field] !== 'boolean')
        throw error('ADMIN_UNSUPPORTED_DTO');
    if (!Array.isArray(provider.chosen) || provider.chosen.length !== 0 ||
        provider.move !== undefined) throw error('ADMIN_UNSUPPORTED_DTO');
    if (id !== 'codex' && ['noModels', 'bestInFamily', 'freeOnly']
      .some(key => provider[key] !== false)) throw error('ADMIN_UNSUPPORTED_DTO');
  }
  const target = accountKey(email);
  if (Object.hasOwn(provider, 'account') && !record(provider.account))
    throw error('ADMIN_UNSUPPORTED_DTO');
  const keyProvider = provider.account === undefined;
  if (keyProvider) {
    if (!Array.isArray(provider.keyList) || !provider.keyList.length ||
        provider.keyList.some(row => !record(row) || !/^[a-f0-9]{10}$/.test(row.id)))
      throw error('ADMIN_IDENTITY_UNKNOWN');
    const identities = new Set(provider.keyList.map(row => row.id));
    if (identities.size !== provider.keyList.length) throw error('ADMIN_IDENTITY_AMBIGUOUS');
    const selected = provider.keyList.find(row => row.id === target);
    if (!selected || !readOnly && selected.on !== true) throw error('ADMIN_IDENTITY_UNKNOWN');
    return located(provider, target, target, identities, 'key-id');
  }
  const account = provider.account;
  if (!record(account) || account.agent !== id || account.wsl || provider.preset)
    throw error('ADMIN_UNSUPPORTED_DTO');
  const builtin = account.builtin;
  const pluginProvider = typeof builtin === 'string' && builtin.length > 0;
  if (pluginProvider ? !providerID(builtin) || id !== builtin && id !== `${builtin}-plugin`
    : !nativeProviders.has(id)) throw error('ADMIN_UNSUPPORTED_DTO');
  const logins = account.logins;
  if (!Array.isArray(logins) || !logins.every(record)) throw error('ADMIN_IDENTITY_UNKNOWN');
  const matches = logins.filter(login => accountKey(login?.user) === target);
  if (matches.length !== 1)
    throw error(matches.length ? 'ADMIN_IDENTITY_AMBIGUOUS' : 'ADMIN_IDENTITY_UNKNOWN');
  const identities = new Set(logins.map(login => accountKey(login.user)));
  if (identities.size !== logins.length) throw error('ADMIN_IDENTITY_AMBIGUOUS');
  const expectedAgent = pluginProvider ? `plugin:${builtin}` : id;
  if (logins.some(login => login.agent && login.agent !== expectedAgent) ||
      !readOnly && (matches[0].token || matches[0].accessOnly || matches[0].paused ||
      matches[0].lapsed || matches[0].on !== true) ||
      pluginProvider && (target === 'signed in' || target.startsWith('api key …') || / \(\d+\)$/.test(target)))
    throw error('ADMIN_IDENTITY_UNKNOWN');
  const targetKey = matches[0].user;
  return located(provider, target, targetKey, identities, 'account-user');
}

function located(provider, target, targetKey, identities, identityKind) {
  if (provider.proxy !== undefined && typeof provider.proxy !== 'string')
    throw error('ADMIN_UNSUPPORTED_DTO');
  const proxies = Object.hasOwn(provider, 'accountProxies') ? provider.accountProxies : {};
  if (!record(proxies) || Object.entries(proxies).some(([key, value]) =>
      !identities.has(accountKey(key)) || accountKey(key) !== key ||
      typeof value !== 'string' || !value.trim() || value !== value.trim()))
    throw error('ADMIN_UNSUPPORTED_DTO');
  const proxy = proxies[accountKey(targetKey)];
  return { provider, email: target, targetKey, identities, identityKind, current: proxy ?
    { kind: 'proxy', value: proxy } : { kind: 'inherit' } };
}

function formFor(provider, target, proxy) {
  // provider/save preserves some omitted fields and resets other editor
  // fields. Reconstruct only audited public editor values. `models` in GET
  // is a fetched catalogue, while `chosen` is the actual editor selection.
  const key = accountKey(target);
  const form = { id: provider.id, accountProxies: { ...(provider.accountProxies ?? {}) } };
  for (const field of ['name', 'chat', 'responses', 'anthropic', 'gemini', 'headers',
    'fallback', 'unlisted', 'noModels', 'bestInFamily', 'freeOnly', 'pinUpstream',
    'unredacted', 'countFree', 'billing'])
    if (Object.hasOwn(provider, field)) form[field] = structuredClone(provider[field]);
  form.models = [...provider.chosen];
  if (!provider.account) {
    // A custom API provider needs its public editor endpoints in the save
    // form. Never copy masked keys, fetched model catalogues or arbitrary DTO
    // fields into that form. Narrow admission requires empty chosen picks.
    for (const field of ['preset', 'balanceURL', 'balancePath',
      'balanceMethod', 'baseAPI', 'modelsURL'])
      if (Object.hasOwn(provider, field)) form[field] = structuredClone(provider[field]);
  }
  if (proxy === null) delete form.accountProxies[key];
  else Object.defineProperty(form.accountProxies, key, {
    value: proxy, enumerable: true, writable: true, configurable: true,
  });
  return form;
}

function publicScope(provider) {
  const copy = structuredClone(provider);
  // The official DTO omits an empty map. Treat only that documented omission
  // and an explicit empty map alike, keeping all nonempty entries in scope.
  copy.accountProxies ??= {};
  // These values are observations of a fetched catalog or login heartbeat.
  // They are not provider settings and must not make an otherwise unchanged
  // save fail its optimistic readback check.
  delete copy.fetched;
  delete copy.models;
  delete copy.exposed;
  delete copy.draws;
  delete copy.drawIds;
  delete copy.drawNames;
  delete copy.drawPicks;
  delete copy.transcribeIds;
  delete copy.audioNames;
  if (Array.isArray(copy.account?.logins)) {
    copy.account.logins = copy.account.logins.map(login => {
      const stable = { ...login };
      delete stable.seen;
      delete stable.until;
      return stable;
    });
  }
  delete copy.egress;
  delete copy.edited;
  return scopeHash(copy);
}

function proxyPlan(observation, proxy, restoring = false) {
  if (!observation?.raw || observation.identity?.state !== 'unique')
    throw error('ADMIN_IDENTITY_UNKNOWN');
  let value;
  if (proxy?.kind === 'inherit' && Object.keys(proxy).join(',') === 'kind') value = null;
  else if (proxy?.kind === 'proxy' && Object.keys(proxy).sort().join(',') === 'kind,value' &&
      typeof proxy.value === 'string') {
    const match = /^http:\/\/magpie:[A-Za-z0-9_-]{43}@127\.0\.0\.1:([1-9][0-9]{3,4})$/.exec(proxy.value);
    if (!restoring && (!match || Number(match[1]) < 1024 || Number(match[1]) > 65535))
      throw error('ADMIN_UNSUPPORTED_DTO');
    if (restoring && (!proxy.value || Buffer.byteLength(proxy.value) > 4096 ||
        /[\u0000-\u0020\u007f]/.test(proxy.value)))
      throw error('ADMIN_UNSUPPORTED_DTO');
    value = proxy.value;
  } else throw error('ADMIN_UNSUPPORTED_DTO');
  const form = formFor(observation.raw, observation.identityKey, value);
  return { form, expectedScope: publicScope({ ...observation.raw, ...form }),
    expectedValue: value === null ? { kind: 'inherit' } : { kind: 'proxy', value } };
}

function originalForRestore(observation, binding) {
  if (!binding || binding.provider !== observation?.provider ||
      binding.identityKind !== observation.identityKind || binding.identityKey !== observation.identityKey ||
      binding.reviewedScope !== observation.currentScope ||
      !same(binding.acceptedValue, observation.currentValue) ||
      !(same(binding.managedValue, observation.currentValue) &&
        same(binding.lastAppliedValue, observation.currentValue) ||
        binding.phase === 'restored' && same(binding.originalValue, observation.currentValue)))
    throw error('ADMIN_READBACK_CONFLICT');
  return binding.originalValue;
}

export function createMagpieAdmin({ baseUrl, adminKey, request = requestJSON, fetcher } = {}) {
  if (typeof baseUrl !== 'string' || typeof adminKey !== 'string' || !adminKey || typeof request !== 'function')
    throw error('ADMIN_UNAVAILABLE');
  const root = new URL('/v1/magpie/admin/', parseLoopback(baseUrl));
  async function call(path, options = {}) {
    const url = new URL(path, root).href;
    return fetcher ? fetcher(url, { ...options, token: adminKey }) : request(url, { ...options, token: adminKey });
  }
  async function listAccountStates(signal) {
    const raw = await call('providers', { signal }), rows = [];
    for (const provider of providerList(raw)) {
      if (!providerID(provider.id)) continue;
      const identities = provider.account?.logins ?? provider.keyList ?? [];
      if (!Array.isArray(identities)) continue;
      for (const identity of identities) {
        if (rows.length >= 4096) throw error('ADMIN_BAD_RESPONSE');
        const target = provider.account ? identity?.user : identity?.id;
        if (typeof target !== 'string' || !target.trim() || target.length > 512 || /[\u0000-\u001f\u007f]/.test(target)) continue;
        let readable, writable, reason;
        try {
          readable = locateProvider(raw, target, provider.id, { readOnly: true });
          writable = locateProvider(raw, target, provider.id);
        } catch (failure) {
          reason = ERROR_CODES.has(failure.code) ? failure.code : 'ADMIN_IDENTITY_UNKNOWN';
        }
        const account = Object.freeze({
          provider: provider.id, providerName: typeof provider.name === 'string' && provider.name.length <= 120 && provider.name ? provider.name : provider.id,
          target, identityKind: readable?.identityKind ?? (provider.account ? 'account-user' : 'key-id'),
          identityKey: readable?.email ?? target, readable: Boolean(readable),
          selectable: Boolean(writable), reason: reason ?? null,
          currentKind: readable?.current.kind ?? 'unknown',
          inheritsDefault: readable?.current.kind === 'inherit' && !provider.proxy,
        });
        // Backend-only material for comparing a stored binding with the actual
        // account proxy. Public lists never include proxy values or raw DTOs.
        rows.push(Object.freeze({ account, currentValue: readable?.current }));
      }
    }
    return Object.freeze(rows);
  }
  return Object.freeze({
    listAccountStates,
    async listAccounts(signal) {
      return Object.freeze((await listAccountStates(signal)).map(row => row.account));
    },
    previewProxy(observation, proxy) {
      const { expectedScope, expectedValue } = proxyPlan(observation, proxy);
      return Object.freeze({ expectedScope, expectedValue: Object.freeze(expectedValue) });
    },
    previewRestore(observation, binding) {
      const { expectedScope, expectedValue } = proxyPlan(
        observation, originalForRestore(observation, binding), true);
      return Object.freeze({ expectedScope, expectedValue: Object.freeze(expectedValue) });
    },
    async saveRestore(observation, binding, signal) {
      const proxy = originalForRestore(observation, binding);
      return saveProxy(this, observation, proxy, signal, true);
    },
    async observe(email, signal, providerId = 'codex') {
      const raw = await call('providers', { signal });
      const located = locateProvider(raw, email, providerId);
      return Object.freeze({
        provider: providerId, identity: { state: 'unique', selectable: true },
        identityKind: located.identityKind, identityKey: located.email, identityRawKey: located.targetKey,
        currentScope: publicScope(located.provider), currentValue: located.current,
        raw: located.provider,
      });
    },
    async saveProxy(observation, proxy, signal) {
      return saveProxy(this, observation, proxy, signal, false);
    },
  });
  async function saveProxy(admin, observation, proxy, signal, restoring) {
    if (!observation?.raw || observation.identity?.state !== 'unique') throw error('ADMIN_IDENTITY_UNKNOWN');
    const target = observation.identityRawKey || observation.identityKey;
    const latest = await admin.observe(observation.identityKey, signal, observation.provider);
    if (latest.currentScope !== observation.currentScope || !same(latest.currentValue, observation.currentValue))
      throw error('ADMIN_READBACK_CONFLICT');
    const { form, expectedScope, expectedValue } = proxyPlan(latest, proxy, restoring);
    let writeFailure;
    try {
      const result = await call('provider/save', { method: 'POST', body: form, signal });
      if (result?.error) writeFailure = error('ADMIN_SAVE_REJECTED');
    } catch (failure) {
      writeFailure = ERROR_CODES.has(failure?.code) ? failure : error('ADMIN_SAVE_REJECTED');
    }
    // Magpie may persist the provider and then return an error from later
    // work in the same request. A failed or lost response therefore needs
    // a fresh read before the caller can resolve its durable intent.
    let after;
    try { after = await admin.observe(target, signal, observation.provider); }
    catch { throw writeFailure ?? error('ADMIN_UNAVAILABLE'); }
    if (after.currentScope !== expectedScope || !same(after.currentValue, expectedValue)) {
      if (writeFailure && after.currentScope === observation.currentScope &&
          same(after.currentValue, observation.currentValue)) throw writeFailure;
      throw error('ADMIN_READBACK_CONFLICT');
    }
    return Object.freeze({ ...after, expectedScope, expectedValue });
  }
}

export { ERROR_CODES };
