// Passwordless local page access. Embedded credentials stay in document memory.
// Browser renewal credentials are HttpOnly cookies and never enter this script.
(() => {
  const get = id => document.getElementById(id);
  const browser = document.body.dataset.transport === 'browser';
  const listeners = new Set();
  const statusListeners = new Set();
  const accountListeners = new Set();
  let session, renewal, accessToken, accessExpires = 0, renewing, localMode = false, authGeneration = 0;
  let shown = true;
  let dirtyPreference = false, bridgeReady = false, bridgeRemote = true, bridgeId = 90000;
  const pendingBridge = new Map();
  const ticketNode = document.querySelector('meta[name="mps-page-ticket"]');
  let pageTicket = ticketNode?.content;
  ticketNode?.remove();
  let accountState, accountBusy = false;
  const errorMessage = error => error.status === 429 ? '操作过于频繁，请稍后重试。'
    : error.status === 401 ? '页面连接已失效，请重新连接。'
    : '连接未完成，请确认后台可用后重试。';
  const report = text => { get('auth-status').textContent = text; for (const listener of statusListeners) listener(text); };
  const emit = () => { for (const listener of listeners) listener(session); };
  async function raw(path, options = {}) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), path.startsWith('api/auth/accounts/') ? 60000 : 15000);
    try {
      const response = await fetch(path, { ...options, cache: 'no-store', redirect: 'error',
        credentials: browser ? 'same-origin' : 'omit', signal: controller.signal });
      const data = await response.json();
      if (!response.ok) {
        const error = new Error('AUTH_REQUEST_FAILED'); error.status = response.status; error.code = data.error; throw error;
      }
      return data;
    } finally { clearTimeout(timer); }
  }
  const json = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  async function options(path, supplied = {}) {
    const headers = { ...supplied.headers };
    if (session) {
      if (browser) {
        delete headers.Authorization;
        if (!['GET', 'HEAD'].includes(supplied.method ?? 'GET')) headers['X-MPS-CSRF'] = session.csrf;
      } else {
        if (accessExpires - Date.now() < 60000) {
          if (!renewing) renewing = raw('api/auth/renew', json({ renewal })).then(result => {
            if (!session || result.id !== session.id) throw new Error('STALE_AUTHORIZATION');
            accessToken = result.token; accessExpires = result.accessExpires;
          }).finally(() => { renewing = undefined; });
          await renewing;
        }
        headers.Authorization = `Bearer ${accessToken}`;
      }
    }
    return { ...supplied, headers, credentials: browser ? 'same-origin' : 'omit' };
  }
  async function authenticated(path, supplied = {}) { return raw(path, await options(path, supplied)); }
  function renderConnection() {
    get('auth-reconnect').hidden = Boolean(session);
    get('legacy-pairing').hidden = Boolean(session) || browser || localMode;
    get('auth-logout-all').hidden = !session;
    if (!session) { get('accounts-connection').hidden = true; accountState = undefined; get('account-auth-confirm').checked = false; }
  }
  function validate(result) {
    if (!result || !/^[A-Za-z0-9_-]{43}$/.test(result.id ?? '') || !Array.isArray(result.capabilities) ||
        result.transport !== (browser ? 'browser' : 'embedded') ||
        !result.capabilities.every(value => ['profile.read', 'profile.manage', 'runtime.operate', 'accounts.bind'].includes(value))) throw new Error('INVALID_AUTHORIZATION');
    if (browser ? !/^[A-Za-z0-9_-]{43}$/.test(result.csrf ?? '') :
      !/^[A-Za-z0-9_-]{43}$/.test(result.token ?? '') || !Number.isSafeInteger(result.accessExpires)) throw new Error('INVALID_AUTHORIZATION');
  }
  async function savePreference() {
    if (!session) return;
    const desired = get('open-in-browser').checked;
    const result = await authenticated('api/auth/preferences', json({ openInBrowser: desired }));
    if (result.openInBrowser !== desired) throw new Error('INVALID_PREFERENCE');
    dirtyPreference = false;
  }
  async function accept(result) {
    validate(result);
    session = result; accessToken = result.token; accessExpires = result.accessExpires ?? 0;
    renewal = result.renewal;
    if (!dirtyPreference) get('open-in-browser').checked = result.openInBrowser;
    renderConnection();
    report('');
    emit();
    if (dirtyPreference) {
      try { await savePreference(); } catch { report('已连接，打开方式尚未保存，请稍后重新选择。'); }
    }
    await refreshAccounts();
  }
  function forget() {
    authGeneration++;
    session = undefined; renewal = accessToken = undefined; accessExpires = 0;
    renderConnection(); emit();
  }
  async function logout() {
    try { await authenticated('api/session', { method: 'DELETE' }); forget(); report('已断开当前页面，代理运行和账号关联保持原样。'); }
    catch { forget(); report('断开结果尚未确认，恢复连接后请再次核对。'); }
  }
  function bridge(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++bridgeId;
      const timer = setTimeout(() => { pendingBridge.delete(id); reject(new Error('BRIDGE_UNAVAILABLE')); }, 1800);
      pendingBridge.set(id, { resolve, reject, timer });
      parent.postMessage({ magpie: 1, id, method, params }, '*');
    });
  }
  function applyTheme(theme) {
    if (browser || typeof theme?.dark !== 'boolean') return;
    const root = document.documentElement;
    root.style.colorScheme = theme.dark ? 'dark' : 'light';
    // Only host-provided colour tokens are accepted. Layout and CSS rules stay local.
    const colors = { bg:'page', card:'surface', fg:'text', 'fg-2':'muted', line:'line',
      accent:'accent', 'accent-fg':'accent-text', 'accent-soft':'accent-soft', green:'good' };
    for (const [token, name] of Object.entries(colors)) {
      const value = theme.tokens?.[token];
      if (typeof value === 'string' && value.length <= 160 && CSS.supports('color', value) &&
          !/var\(|url\(|env\(/i.test(value)) root.style.setProperty(`--${name}`, value);
      else root.style.removeProperty(`--${name}`);
    }
  }
  addEventListener('message', event => {
    if (event.source !== parent || event.data?.magpie !== 1) return;
    if (event.data.event === 'theme') { applyTheme(event.data.data); return; }
    if (event.data.event === 'visibility') { shown = Boolean(event.data.data?.visible); return; }
    const reply = event.data, pending = pendingBridge.get(reply.id);
    if (!pending || !Object.hasOwn(reply, 'result') && !Object.hasOwn(reply, 'error')) return;
    pendingBridge.delete(reply.id); clearTimeout(pending.timer);
    if (reply.error) pending.reject(new Error('BRIDGE_UNAVAILABLE')); else pending.resolve(reply.result);
  });
  get('open-in-browser').addEventListener('change', async () => {
    dirtyPreference = true;
    get('browser-fallback').hidden = true;
    get('browser-address').textContent = '';
    if (session) {
      try { await savePreference(); report('打开方式已保存，下次打开时生效。'); }
      catch { report('打开方式尚未保存，请恢复连接后重试。'); }
    } else report('');
  });
  get('open-management').addEventListener('click', () => {
    if (!get('open-in-browser').checked) {
      report(session ? '已在 Magpie 内连接，可直接管理订阅。' : '请点击重新连接。'); return;
    }
    if (!bridgeReady || bridgeRemote) { report('当前宿主不支持此打开方式，请继续在 Magpie 内使用。'); return; }
    const here = new URL(location.href);
    if (here.protocol !== 'http:' || here.hostname !== '127.0.0.1' || here.username || here.password) {
      report('无法确认同机服务地址，请继续在 Magpie 内使用。'); return;
    }
    // Send on the actual click, before awaiting any persistence or network work.
    bridge('url.open', { url: `${here.origin}/browser/#prefer-browser` }).then(() => {
      get('browser-fallback').hidden = true;
      get('browser-address').textContent = '';
      report('已请求在系统浏览器打开。');
    }, () => {
      get('browser-address').textContent = `${here.origin}/browser/`;
      get('browser-fallback').hidden = false;
      report('宿主暂不支持直接打开，可手动打开下方本机地址，或继续内嵌使用。');
    });
  });
  function renderAccounts() {
    get('accounts-connection').hidden = !session || !accountState?.available;
    for (const id of ['account-auth-connect', 'account-auth-reconcile', 'account-auth-clear', 'account-auth-disconnect', 'account-auth-refresh']) get(id).disabled = accountBusy || id !== 'account-auth-refresh' && accountState?.state === 'unavailable';
    get('account-auth-connect').hidden = Boolean(accountState?.connected || accountState?.pending);
    get('account-auth-reconcile').hidden = !accountState?.pending;
    get('account-auth-clear').hidden = !accountState?.pending;
    get('account-auth-disconnect').hidden = !accountState?.connected;
    get('account-auth-consent').textContent = accountState?.connected
      ? '确认撤销插件专用管理密钥，已先恢复账号代理并解除本地引用'
      : accountState?.pending ? '确认核对或清理上次连接的专用密钥，不重新创建'
      : '同意创建并安全保存上述专用管理密钥';
    const messages = { connected: '账号管理已连接。', disconnected: '尚未连接账号管理。', pending: '上次连接结果尚未确认，请先核对或清理，不会重复创建。',
      revoked: '专用管理密钥已失效，请先断开并核对，再决定重新连接。', unavailable: '连接凭据已保存，当前无法验证，请稍后刷新状态。' };
    get('account-auth-status').textContent = messages[accountState?.state] ?? '账号授权状态暂不可用。';
    for (const listener of accountListeners) listener(accountState);
  }
  async function refreshAccounts() {
    if (!session) return;
    const owner = session.id;
    try {
      const state = await authenticated('api/auth/accounts');
      if (session?.id !== owner) return;
      accountState = state; renderAccounts();
    } catch {
      if (session?.id === owner) { accountState = { ...accountState, available: true, state: 'unavailable' }; renderAccounts(); }
    }
  }
  async function accountRequest(action) {
    if (!session || accountBusy || !accountState) return;
    if (!get('account-auth-confirm').checked) { report('请先阅读并勾选账号管理授权确认。'); return; }
    const owner = session.id; accountBusy = true; renderAccounts();
    get('account-auth-confirm').checked = false;
    try {
      await authenticated(`api/auth/accounts/${action}`, json({ confirm: true }));
      if (session?.id !== owner) return;
      const updated = await authenticated('api/auth/session');
      await accept({ ...session, ...updated, ...(browser ? {} : { token: accessToken, renewal, accessExpires }) });
      report(action === 'connect' || action === 'reconcile' ? '账号管理连接已确认，绑定账号仍需单独预览和确认。' : '专用账号管理连接已清理，订阅和代理运行保持原样。');
    } catch (error) {
      if (session?.id !== owner) return;
      report(error.code === 'account_connection_pending' ? '连接结果尚未确认，请先只读核对或清理，不会重复创建。'
        : error.code === 'account_connection_busy' ? '账号连接操作仍在进行，请稍后核对。'
        : error.code === 'account_bindings_remain' ? '仍有账号代理引用，请先恢复原代理并解除本地引用。' : errorMessage(error));
      await refreshAccounts();
    } finally { accountBusy = false; if (session?.id === owner) renderAccounts(); }
  }
  for (const [id, action] of [['account-auth-connect', 'connect'], ['account-auth-reconcile', 'reconcile'], ['account-auth-clear', 'clear-pending'], ['account-auth-disconnect', 'disconnect']])
    get(id).addEventListener('click', () => accountRequest(action));
  get('account-auth-refresh').addEventListener('click', async () => {
    try { await globalThis.mpsAuthorization.recover(); } catch { /* Keep the last view and report availability below. */ }
    await refreshAccounts();
  });
  get('auth-reconnect').addEventListener('click', () => location.reload());
  get('auth-logout-all').addEventListener('click', () => { get('all-sessions-panel').hidden = false; });
  get('auth-revoke-all').addEventListener('click', async () => {
    if (!get('auth-revoke-confirm').checked) { report('请先确认断开全部页面。'); return; }
    try {
      await authenticated('api/auth/logout-all', json({ confirm: true }));
      get('all-sessions-panel').hidden = true; get('auth-revoke-confirm').checked = false;
      forget(); report('已断开全部页面，代理运行和账号关联保持原样。');
    } catch (error) { report(errorMessage(error)); }
  });
  globalThis.mpsAuthorization = Object.freeze({
    get active() { return Boolean(session); },
    get accountsAvailable() { return Boolean(accountState?.available); },
    get browser() { return browser; },
    get visible() { return shown && !document.hidden; },
    options, logout,
    expire() { forget(); report('页面连接已失效，请重新连接。'); },
    async recover() {
      if (!session) return false;
      try {
        if (!browser) {
          const result = await raw('api/auth/renew', json({ renewal }));
          if (!session || result.id !== session.id) return false;
          accessToken = result.token; accessExpires = result.accessExpires;
        }
        const updated = await authenticated('api/auth/session');
        if (!session || session.id !== updated.id) return false;
        const changed = JSON.stringify(session.capabilities) !== JSON.stringify(updated.capabilities) ||
          session.accountGeneration !== updated.accountGeneration;
        session = { ...session, ...updated };
        if (changed) emit();
        return true;
      } catch (error) {
        if (error.status === 401) { forget(); report('页面连接已失效，请重新连接。'); return false; }
        throw error;
      }
    },
    onChange(listener) { listeners.add(listener); if (session) listener(session); },
    onStatus(listener) { statusListeners.add(listener); listener(get('auth-status').textContent); },
    onAccountsChange(listener) { accountListeners.add(listener); listener(accountState); },
  });
  (async () => {
    const attempt = authGeneration;
    try {
      const state = await raw('api/auth/status');
      if (attempt !== authGeneration) return;
      if (!state.enabled || !state.passwordless) {
        get('authorization-panel').hidden = true;
        get('legacy-pairing').hidden = browser;
        return;
      }
      localMode = true;
      get('authorization-panel').hidden = false;
      get('open-in-browser').checked = state.openInBrowser;
      if (browser && location.hash === '#prefer-browser') {
        get('open-in-browser').checked = true; dirtyPreference = true;
        history.replaceState(null, '', location.pathname);
      }
      get('open-management').hidden = browser;
      renderConnection();
      if (!browser && parent !== globalThis) {
        bridge('hello').then(hello => {
          applyTheme(hello);
          bridgeReady = true; bridgeRemote = Boolean(hello?.service);
          if (bridgeRemote) {
            get('open-in-browser').disabled = true;
            get('opening-help').hidden = false;
            get('opening-help').textContent = '远程 Magpie Web 仅支持内嵌管理。';
          }
        }, () => { /* The connection remains usable without browser-opening support. */ });
      }
      if (browser) {
        try {
          const restored = await raw('api/auth/session');
          if (attempt === authGeneration) await accept(restored);
          return;
        } catch (error) { if (error.status !== 401) throw error; }
      }
      if (!/^[A-Za-z0-9_-]{43}$/.test(pageTicket ?? '')) throw new Error('PAGE_TICKET_UNAVAILABLE');
      const ticket = pageTicket; pageTicket = undefined;
      const result = await raw('api/auth/open', json({ ticket }));
      if (attempt === authGeneration) await accept(result);
    } catch (error) {
      get('authorization-panel').hidden = false;
      get('open-management').hidden = browser;
      get('auth-reconnect').hidden = false;
      report(errorMessage(error));
    }
  })();
})();
