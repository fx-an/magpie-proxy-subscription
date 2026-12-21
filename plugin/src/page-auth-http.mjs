// Browser cookies and opaque-origin Bearer sessions are separate transports.
// All business commands are still dispatched by the existing page service.
const fail = (code, status = 400) => Object.assign(new Error(code), { code, status });
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === [...keys].sort().join(',');
export function pageTransport(req, host) {
  const browser = req.url.startsWith('/browser/');
  const path = browser ? req.url.slice('/browser'.length) : req.url;
  if (browser) {
    if (req.headers.origin !== undefined && req.headers.origin !== `http://${host}`) throw fail('bad_origin', 403);
    if (req.headers['sec-fetch-site'] !== undefined && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) throw fail('bad_origin', 403);
    if (['iframe', 'frame', 'object', 'embed'].includes(req.headers['sec-fetch-dest'])) throw fail('bad_frame', 403);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin !== `http://${host}`) throw fail('bad_origin', 403);
  } else if (req.headers.origin && req.headers.origin !== 'null') throw fail('bad_origin', 403);
  return { browser, path };
}
export function createPageAuthorizationHTTP({ authorization, getHost, readJSON, send, now = Date.now, onRevoke = () => {}, onAccountsChanged = async () => {} }) {
  const cookieName = () => `mps_browser_${getHost().split(':').at(-1)}`;
  function cookie(req) {
    const values = String(req.headers.cookie ?? '').split(';').map(part => part.trim()).filter(part => part.startsWith(`${cookieName()}=`));
    if (values.length !== 1) throw fail('unauthorized', 401);
    return values[0].slice(cookieName().length + 1);
  }
  function setCookie(res, token, remember, expires) {
    res.setHeader('Set-Cookie', `${cookieName()}=${token}; Path=/browser/; HttpOnly; SameSite=Strict${
      remember ? `; Max-Age=${Math.max(0, Math.floor((expires - now()) / 1000))}` : ''}`);
  }
  function clearCookie(res) { res.setHeader('Set-Cookie', `${cookieName()}=; Path=/browser/; HttpOnly; SameSite=Strict; Max-Age=0`); }
  async function identity(req, browser) {
    if (!authorization) throw fail('unauthorized', 401);
    const token = browser ? cookie(req) : req.headers.authorization?.replace(/^Bearer /, '');
    if (!browser && !req.headers.authorization?.startsWith('Bearer ')) throw fail('unauthorized', 401);
    const csrf = browser && !['GET', 'HEAD'].includes(req.method) ? req.headers['x-mps-csrf'] ?? '' : undefined;
    return authorization.authenticate(token, browser ? 'browser' : 'embedded', csrf);
  }
  return Object.freeze({
    identity,
    clearCookie,
    async publicRoute(req, res, path, browser) {
      if (path === '/api/auth/status') {
        if (req.method !== 'GET') throw fail('method_not_allowed', 405);
        if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0)) throw fail('body_forbidden');
        send(res, 200, { enabled: Boolean(authorization), initialized: authorization?.status().initialized ?? false,
          ...(authorization?.passwordless ? { passwordless: true } : {}),
          openInBrowser: authorization?.presentation().openInBrowser ?? false });
        return true;
      }
      if (!['/api/auth/setup', '/api/auth/login', '/api/auth/open', '/api/auth/renew'].includes(path)) return false;
      if (!authorization) throw fail('authorization_unavailable', 503);
      if (req.method !== 'POST') throw fail('method_not_allowed', 405);
      const body = await readJSON(req, { pairing: false, limit: 4096 });
      if (path === '/api/auth/open') {
        if (!exact(body, ['ticket'])) throw fail('invalid_page_ticket', 401);
        const result = await authorization.openPage(body.ticket, browser ? 'browser' : 'embedded');
        if (browser) {
          setCookie(res, result.renewal, false, result.expires);
          const { renewal, ...data } = result;
          send(res, 200, data);
        } else send(res, 200, result);
      } else if (path === '/api/auth/setup') {
        if (!exact(body, ['code', 'password'])) throw fail('invalid_setup');
        const result = await authorization.initialize(body.code, body.password);
        onRevoke();
        send(res, 200, result);
      } else if (path === '/api/auth/login') {
        if (!exact(body, ['password', 'remember'])) throw fail('invalid_login');
        const result = await authorization.login(body.password, browser ? 'browser' : 'embedded', body.remember);
        if (browser) {
          setCookie(res, result.renewal, result.remember, result.expires);
          const { renewal, ...data } = result;
          send(res, 200, data);
        } else send(res, 200, result);
      } else {
        if (browser || !exact(body, ['renewal'])) throw fail('invalid_renewal');
        send(res, 200, await authorization.renew(body.renewal));
      }
      return true;
    },
    async authenticatedRoute(req, res, path, browser, current) {
      if (!['/api/auth/session', '/api/auth/preferences', '/api/auth/logout-all', '/api/auth/accounts', '/api/auth/accounts/connect', '/api/auth/accounts/reconcile', '/api/auth/accounts/clear-pending', '/api/auth/accounts/disconnect'].includes(path)) return false;
      if (req.method === 'GET' && (req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0))) throw fail('body_forbidden');
      if (path === '/api/auth/session') {
        if (req.method !== 'GET') throw fail('method_not_allowed', 405);
        if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0)) throw fail('body_forbidden');
        send(res, 200, current);
      } else if (path === '/api/auth/accounts') {
        if (req.method !== 'GET') throw fail('method_not_allowed', 405);
        send(res, 200, await authorization.accountStatus(current.id));
      } else {
        if (req.method !== 'POST') throw fail('method_not_allowed', 405);
        const body = await readJSON(req, { pairing: false, limit: 4096 });
        if (path === '/api/auth/preferences') {
          if (!exact(body, ['openInBrowser'])) throw fail('invalid_preferences');
          send(res, 200, await authorization.preferences(current.id, body.openInBrowser));
        } else if (path.startsWith('/api/auth/accounts/')) {
          if (!exact(body, authorization.passwordless ? ['confirm'] : ['password', 'confirm']) || body.confirm !== true) throw fail('confirmation_required');
          const method = { '/api/auth/accounts/connect': 'connectAccounts', '/api/auth/accounts/reconcile': 'reconcileAccounts',
            '/api/auth/accounts/clear-pending': 'clearPendingAccounts', '/api/auth/accounts/disconnect': 'disconnectAccounts' }[path];
          const result = await authorization[method](current.id, body.password);
          await onAccountsChanged();
          send(res, 200, result);
        } else {
          if (!exact(body, authorization.passwordless ? ['confirm'] : ['password', 'confirm']) || body.confirm !== true) throw fail('confirmation_required');
          const result = await authorization.logoutAll(current.id, body.password);
          if (browser) clearCookie(res);
          onRevoke();
          send(res, 200, result);
        }
      }
      return true;
    },
  });
}
