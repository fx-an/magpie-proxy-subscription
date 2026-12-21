import { randomBytes, timingSafeEqual } from 'node:crypto';
import { authorizationExists, openAuthorizationStore, readAuthorizationPresentation, writeAuthorizationPresentation, withAccountAuthorizationLock } from './page-auth-store.mjs';

const secret = () => randomBytes(32).toString('base64url');
export const validAuthorizationSecret = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const AUTH_ACCESS_TTL = 5 * 60000;
export const AUTH_DOCUMENT_TTL = 24 * 60 * 60000;
export const AUTH_REMEMBER_TTL = 30 * AUTH_DOCUMENT_TTL;
const capabilities = ['profile.read', 'profile.manage', 'runtime.operate', 'accounts.bind'];
const fail = (code, status = 400) => Object.assign(new Error(code), { code, status });
function passwordValid(value) { return typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 1024 && !/[\u0000]/.test(value); }
function granted(values) {
  if (!Array.isArray(values) || !values.length || values.some(value => !capabilities.includes(value)) || new Set(values).size !== values.length)
    throw fail('invalid_capabilities');
  return [...new Set(['profile.read', ...values])].sort();
}
export function createPageAuthorization({ root, provider, now = Date.now, password = Bun.password, browserDefault = false, accountConnector, canDisconnectAccounts = async () => false,
  localAccess = false, localCapabilities = ['profile.manage', 'runtime.operate'] } = {}) {
  let opening, store, closed = false, activePassword = false, attempts = [], setup;
  const access = new Map();
  const pageTickets = new Map();
  const baseCapabilities = localAccess ? granted(localCapabilities) : undefined;
  const jobs = new Set();
  async function open(create = false) {
    if (closed) throw fail('authorization_closed', 503);
    if (!opening) opening = openAuthorizationStore({ root, provider, create, browserDefault })
      .then(value => { store = value; return value; }).catch(() => { opening = undefined; throw fail('authorization_unavailable', 503); });
    const value = await opening;
    if (closed) throw fail('authorization_closed', 503);
    return value;
  }
  function tracked(fn) {
    if (closed) return Promise.reject(fail('authorization_closed', 503));
    const job = Promise.resolve().then(fn);
    jobs.add(job); job.finally(() => jobs.delete(job)).catch(() => {});
    return job;
  }
  async function checkPassword(value, record) {
    if (activePassword) throw fail('login_busy', 429);
    const time = now(); attempts = attempts.filter(at => time - at < 60000);
    if (attempts.length >= 6) throw fail('login_rate_limit', 429);
    attempts.push(time); activePassword = true;
    try {
      if (!passwordValid(value) || !record.password || !await password.verify(value, record.password)) throw fail('invalid_login', 401);
    } finally { activePassword = false; }
  }
  function identity(record, session) {
    return { id: session.id, transport: session.transport, capabilities: [...session.capabilities],
      expires: session.expires, epoch: record.epoch, openInBrowser: record.openInBrowser,
      accountsConnected: Boolean(record.admin), accountGeneration: record.accountGeneration ?? 0, installation: record.installation };
  }
  function find(record, token, transport) {
    if (!validAuthorizationSecret(token)) throw fail('unauthorized', 401);
    const session = record.sessions.find(value => equal(value.digest, store.digest(token)) && value.transport === transport);
    if (!session || session.epoch !== record.epoch || session.expires <= now()) throw fail('unauthorized', 401);
    return session;
  }
  function issueAccess(record, session) {
    for (const [key, value] of access) if (value.expires <= now()) access.delete(key);
    if (access.size >= 256) throw fail('session_limit', 429);
    const token = secret(), expires = Math.min(now() + AUTH_ACCESS_TTL, session.expires);
    access.set(token, { id: session.id, expires });
    return { token, accessExpires: expires, ...identity(record, session) };
  }
  function newSession(record, transport, remember) {
    record.sessions = record.sessions.filter(value => value.expires > now() && value.epoch === record.epoch);
    if (localAccess && record.sessions.length >= 64) {
      const removed = record.sessions.shift();
      for (const [key, value] of access) if (value.id === removed.id) access.delete(key);
    }
    if (record.sessions.length >= 64) throw fail('session_limit', 429);
    const renewal = secret(), csrf = secret();
    const session = { id: secret(), digest: store.digest(renewal), transport, csrf,
      capabilities: [...record.capabilities], epoch: record.epoch,
      expires: now() + (transport === 'browser' && remember ? AUTH_REMEMBER_TTL : AUTH_DOCUMENT_TTL), remember };
    record.sessions.push(session);
    return { session, renewal };
  }
  function activeSession(record, id) {
    const session = record.sessions.find(value => value.id === id && value.expires > now() && value.epoch === record.epoch);
    if (!session) throw fail('unauthorized', 401);
    return session;
  }
  async function verifiedOwner(id, value) {
    const db = await open(), record = db.read();
    activeSession(record, id);
    if (!localAccess || !record.localAccess) await checkPassword(value, record);
    if (db.read().epoch !== record.epoch) throw fail('unauthorized', 401);
    return { db, record };
  }
  function accountGuard(db, id, epoch) {
    const current = db.read(); activeSession(current, id);
    if (current.epoch !== epoch) throw fail('unauthorized', 401);
  }
  function connected(db, pending, result) {
    return db.mutate(record => {
      if (record.admin?.name === result.name && !record.provisioning) return { connected: true, pending: false };
      if (record.provisioning?.name !== pending.name) throw fail('account_connection_pending', 409);
      record.admin = result; record.provisioning = null; record.accountGeneration = (record.accountGeneration ?? 0) + 1;
      record.capabilities = granted([...new Set([...record.capabilities, 'accounts.bind'])]);
      for (const session of record.sessions) session.capabilities = granted([...new Set([...session.capabilities, 'accounts.bind'])]);
      return { connected: true, pending: false };
    });
  }
  return Object.freeze({
    get passwordless() { return localAccess; },
    sessionActive(id) {
      if (closed || !store) return false;
      const record = store.read();
      if (localAccess && !record.localAccess) return false;
      return record.sessions.some(session => session.id === id && session.epoch === record.epoch && session.expires > now());
    },
    status() { return { initialized: Boolean(store?.read().password) || authorizationExists(root),
      ...(localAccess ? { passwordless: true } : {}) }; },
    issuePage(transport) {
      if (closed) throw fail('authorization_closed', 503);
      if (!localAccess || !['embedded', 'browser'].includes(transport)) throw fail('page_access_unavailable', 403);
      for (const [key, ticket] of pageTickets) if (ticket.expires <= now()) pageTickets.delete(key);
      if (pageTickets.size >= 128) throw fail('page_open_rate_limit', 429);
      const code = secret(), expires = now() + 60000;
      pageTickets.set(code, { transport, expires });
      return { code, expires };
    },
    openPage(code, transport) { return tracked(async () => {
      const ticket = validAuthorizationSecret(code) ? pageTickets.get(code) : undefined;
      if (!localAccess || !ticket || ticket.transport !== transport || ticket.expires <= now())
        throw fail('invalid_page_ticket', 401);
      pageTickets.delete(code);
      const db = await open(true);
      return db.mutate(record => {
        if (!record.localAccess) {
          record.password = null; record.localAccess = true;
          record.epoch++; record.sessions = []; access.clear();
        }
        record.capabilities = granted([...baseCapabilities,
          ...(record.admin && accountConnector ? ['accounts.bind'] : [])]);
        const { session, renewal } = newSession(record, transport, false);
        return transport === 'embedded' ? { ...issueAccess(record, session), renewal }
          : { ...identity(record, session), renewal, csrf: session.csrf, remember: false };
      });
    }); },
    issueSetup(values = ['profile.manage', 'runtime.operate'], reset = false) {
      if (closed) throw fail('authorization_closed', 503);
      if (localAccess) throw fail('password_removed', 410);
      // No keychain or business profile access until a valid setup token is consumed.
      if (authorizationExists(root) && !reset) throw fail('already_initialized', 409);
      if (reset && !authorizationExists(root)) throw fail('not_initialized', 409);
      setup = { code: secret(), expires: now() + 120000, capabilities: granted(values), reset };
      return { ...setup, capabilities: [...setup.capabilities] };
    },
    initialize(code, value) { return tracked(async () => {
      if (localAccess) throw fail('password_removed', 410);
      if (!setup || setup.expires <= now() || !equal(code, setup.code)) throw fail('invalid_setup', 401);
      if (!passwordValid(value)) throw fail('password_requirements');
      const ticket = setup; setup = undefined;
      const hash = await password.hash(value, { algorithm: 'argon2id', memoryCost: 65536, timeCost: 3 });
      const db = await open(true);
      return db.mutate(record => {
        if (record.password !== null && !ticket.reset) throw fail('already_initialized', 409);
        if (ticket.reset) { record.epoch++; record.sessions = []; access.clear(); }
        if (!record.password || !ticket.reset) record.capabilities = ticket.capabilities;
        record.password = hash;
        return { initialized: true };
      });
    }); },
    login(value, transport, remember = false) { return tracked(async () => {
      if (localAccess) throw fail('password_removed', 410);
      if (!['embedded', 'browser'].includes(transport) || typeof remember !== 'boolean' || transport === 'embedded' && remember)
        throw fail('invalid_login');
      const db = await open(), before = db.read();
      await checkPassword(value, before);
      return db.mutate(record => {
        if (record.epoch !== before.epoch || record.password !== before.password) throw fail('invalid_login', 401);
        const { session, renewal } = newSession(record, transport, remember);
        return transport === 'embedded' ? { ...issueAccess(record, session), renewal }
          : { ...identity(record, session), renewal, csrf: session.csrf, remember };
      });
    }); },
    authenticate(token, transport, csrf) { return tracked(async () => {
      if (!validAuthorizationSecret(token) || !['embedded', 'browser'].includes(transport) ||
          transport === 'embedded' && !access.has(token) || localAccess && !authorizationExists(root)) throw fail('unauthorized', 401);
      const db = await open(), record = db.read();
      if (localAccess && !record.localAccess) throw fail('unauthorized', 401);
      let session;
      if (transport === 'embedded') {
        if (!validAuthorizationSecret(token)) throw fail('unauthorized', 401);
        const entry = access.get(token);
        if (!entry || entry.expires <= now()) throw fail('unauthorized', 401);
        session = record.sessions.find(value => value.id === entry.id && value.transport === 'embedded' && value.epoch === record.epoch && value.expires > now());
        if (!session) throw fail('unauthorized', 401);
      } else {
        session = find(record, token, 'browser');
        if (csrf !== undefined && !equal(csrf, session.csrf)) throw fail('invalid_csrf', 403);
      }
      return { ...identity(record, session), ...(transport === 'browser' ? { csrf: session.csrf } : {}) };
    }); },
    renew(renewal) { return tracked(async () => {
      const db = await open(), record = db.read();
      if (localAccess && !record.localAccess) throw fail('unauthorized', 401);
      const session = find(record, renewal, 'embedded');
      return issueAccess(record, session);
    }); },
    logout(id) { return tracked(async () => {
      const db = await open();
      db.mutate(record => { record.sessions = record.sessions.filter(value => value.id !== id); });
      for (const [key, value] of access) if (value.id === id) access.delete(key);
      return { disconnected: true };
    }); },
    preferences(id, openInBrowser) { return tracked(async () => {
      if (typeof openInBrowser !== 'boolean') throw fail('invalid_preferences');
      const db = await open();
      return db.mutate(record => {
        if (!record.sessions.some(value => value.id === id && value.expires > now() && value.epoch === record.epoch)) throw fail('unauthorized', 401);
        record.openInBrowser = openInBrowser;
        writeAuthorizationPresentation(root, openInBrowser);
        return { openInBrowser };
      });
    }); },
    presentation() { return { openInBrowser: store ? store.read().openInBrowser : readAuthorizationPresentation(root, browserDefault).openInBrowser }; },
    accountStatus(id) { return tracked(async () => {
      const db = await open(), record = db.read(); activeSession(record, id);
      let state = record.provisioning ? 'pending' : record.admin ? 'connected' : 'disconnected';
      if (record.admin && accountConnector) {
        try { await accountConnector.verify(record.admin); }
        catch (error) { state = error.message === 'ADMIN_UNAUTHORIZED' ? 'revoked' : 'unavailable'; }
      }
      return { available: Boolean(accountConnector), connected: Boolean(record.admin), pending: Boolean(record.provisioning), state };
    }); },
    connectAccounts(id, value) { return tracked(async () => {
      if (!accountConnector) throw fail('accounts_unavailable', 503);
      const { db, record: before } = await verifiedOwner(id, value);
      return withAccountAuthorizationLock(root, async () => {
        const current = db.read(); activeSession(current, id);
        if (current.admin) throw fail('accounts_already_connected', 409);
        if (current.provisioning) throw fail('account_connection_pending', 409);
        const intent = await accountConnector.prepare();
        accountGuard(db, id, before.epoch);
        db.mutate(record => {
          if (record.admin || record.provisioning) throw fail('account_connection_pending', 409);
          record.provisioning = intent;
        });
        let result;
        try {
          result = await accountConnector.connect(intent, next => db.mutate(record => {
            if (record.provisioning?.name !== intent.name) throw fail('account_connection_pending', 409);
            record.provisioning = next;
          }), () => accountGuard(db, id, before.epoch));
          accountGuard(db, id, before.epoch);
        } catch { throw fail('account_connection_pending', 409); }
        return connected(db, intent, result);
      });
    }); },
    reconcileAccounts(id, value) { return tracked(async () => {
      if (!accountConnector) throw fail('accounts_unavailable', 503);
      const { db, record: before } = await verifiedOwner(id, value);
      return withAccountAuthorizationLock(root, async () => {
        const intent = db.read().provisioning;
        if (!intent) throw fail('no_pending_account_connection', 409);
        let result;
        try { result = await accountConnector.reconcile(intent); }
        catch { throw fail('account_connection_pending', 409); }
        accountGuard(db, id, before.epoch);
        return connected(db, intent, result);
      });
    }); },
    clearPendingAccounts(id, value) { return tracked(async () => {
      if (!accountConnector) throw fail('accounts_unavailable', 503);
      const { db, record: before } = await verifiedOwner(id, value);
      return withAccountAuthorizationLock(root, async () => {
        accountGuard(db, id, before.epoch);
        const intent = db.read().provisioning;
        if (!intent) throw fail('no_pending_account_connection', 409);
        await accountConnector.remove(intent, () => accountGuard(db, id, before.epoch));
        db.mutate(record => {
          if (record.provisioning?.name !== intent.name) throw fail('account_connection_pending', 409);
          record.provisioning = null;
        });
        return { connected: false, pending: false };
      });
    }); },
    disconnectAccounts(id, value) { return tracked(async () => {
      if (!accountConnector) throw fail('accounts_unavailable', 503);
      const { db, record: before } = await verifiedOwner(id, value);
      return withAccountAuthorizationLock(root, async () => {
        accountGuard(db, id, before.epoch);
        const admin = db.read().admin;
        if (!admin) throw fail('accounts_not_connected', 409);
        if (!await canDisconnectAccounts()) throw fail('account_bindings_remain', 409);
        accountGuard(db, id, before.epoch);
        await accountConnector.remove(admin, () => accountGuard(db, id, before.epoch));
        db.mutate(record => {
          if (record.admin?.name !== admin.name) throw fail('account_connection_pending', 409);
          record.admin = null; record.accountGeneration = (record.accountGeneration ?? 0) + 1;
          record.capabilities = record.capabilities.filter(value => value !== 'accounts.bind');
          for (const session of record.sessions) session.capabilities = session.capabilities.filter(value => value !== 'accounts.bind');
        });
        return { connected: false, pending: false };
      });
    }); },
    withAccountOperation(id, operation) { return tracked(async () => {
      if (!id && !authorizationExists(root)) return operation();
      return withAccountAuthorizationLock(root, async () => {
        if (id) activeSession((await open()).read(), id);
        return operation();
      });
    }); },
    accountCredentials(id) { return tracked(async () => {
      if (!accountConnector) throw new Error('ACCOUNTS_UNAVAILABLE');
      const db = await open(), record = db.read(), session = activeSession(record, id);
      if (!session.capabilities.includes('accounts.bind') || !record.admin) throw new Error('ACCOUNTS_UNAVAILABLE');
      const verified = await accountConnector.verify(record.admin);
      const current = db.read(); activeSession(current, id);
      if (!current.admin || current.accountGeneration !== record.accountGeneration) throw new Error('ACCOUNTS_UNAVAILABLE');
      return { baseUrl: verified?.baseUrl ?? record.admin.baseUrl, adminKey: record.admin.adminKey };
    }); },
    logoutAll(id, value) { return tracked(async () => {
      const db = await open(), before = db.read();
      if (!before.sessions.some(session => session.id === id && session.expires > now() && session.epoch === before.epoch)) throw fail('unauthorized', 401);
      if (!localAccess || !before.localAccess) await checkPassword(value, before);
      db.mutate(record => {
        if (record.epoch !== before.epoch) throw fail('unauthorized', 401);
        record.epoch++; record.sessions = [];
      });
      access.clear();
      return { disconnected: true };
    }); },
    async close() {
      if (!closed) {
        closed = true; setup = undefined; access.clear(); pageTickets.clear();
        await Promise.allSettled([...jobs]);
        if (opening) { try { await opening; } catch { /* No successful store. */ } }
        store?.close();
      }
    },
  });
}
