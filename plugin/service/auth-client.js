// Shared login UI. Embedded credentials stay in this document's memory.
// Browser renewal credentials are HttpOnly cookies and never enter this script.
(() => {
  const get = id => document.getElementById(id);
  const browser = document.body.dataset.transport === 'browser';
  const listeners = new Set();
  let session, renewal, accessToken, accessExpires = 0, renewing, initialized = false, authGeneration = 0;
  let shown = true;
  let dirtyPreference = false, bridgeReady = false, bridgeRemote = true, bridgeId = 90000;
  const pendingBridge = new Map();
  const errorMessage = error => error.status === 429 ? '尝试过于频繁，请稍后重试。'
    : error.code === 'password_requirements' ? '管理密码至少需要 12 个字符。'
    : error.status === 401 ? '密码或初始化码无效，请核对后重试。'
    : '连接未完成，请确认后台可用后重试。';
  const report = text => { get('auth-status').textContent = text; };
  const emit = () => { for (const listener of listeners) listener(session); };
  async function raw(path, options = {}) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15000);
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
  function showLogin() {
    get('remember-choice').hidden = !browser || Boolean(session);
    get('password-panel').hidden = !initialized || Boolean(session);
    get('setup-panel').hidden = initialized || Boolean(session);
    get('auth-password').value = '';
    get('auth-setup-code').value = '';
    get('auth-setup-password').value = '';
    get('auth-password-confirm').value = '';
    get('legacy-pairing').hidden = Boolean(session) || browser;
    get('auth-recovery').hidden = Boolean(session) || !initialized;
    get('auth-logout-all').hidden = !session;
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
    showLogin();
    report(browser ? '已在此浏览器登录。' : '已在 Magpie 内登录，当前页面会自动续期。');
    emit();
    if (dirtyPreference) {
      try { await savePreference(); } catch { report('已登录，打开方式尚未保存，请稍后重新选择。'); }
    }
  }
  async function login() {
    const attempt = ++authGeneration;
    const value = get('auth-password').value;
    get('auth-password').value = '';
    get('auth-login').disabled = true;
    try {
      const result = await raw('api/auth/login', json({ password: value, remember: browser && get('auth-remember').checked }));
      if (attempt === authGeneration) await accept(result);
    } catch (error) { report(errorMessage(error)); }
    finally { get('auth-login').disabled = false; }
  }
  async function setup() {
    const attempt = ++authGeneration;
    const code = get('auth-setup-code').value, value = get('auth-setup-password').value;
    const confirmation = get('auth-password-confirm').value;
    get('auth-setup-code').value = get('auth-setup-password').value = get('auth-password-confirm').value = '';
    if (value !== confirmation) { report('两次输入的管理密码不一致。'); return; }
    get('auth-setup').disabled = true;
    try {
      await raw('api/auth/setup', json({ code, password: value }));
      if (attempt !== authGeneration) return;
      initialized = true; showLogin();
      const result = await raw('api/auth/login', json({ password: value, remember: browser && get('auth-remember').checked }));
      if (attempt === authGeneration) await accept(result);
    } catch (error) { report(errorMessage(error)); }
    finally { get('auth-setup').disabled = false; }
  }
  function forget() {
    authGeneration++;
    session = undefined; renewal = accessToken = undefined; accessExpires = 0;
    showLogin(); emit();
  }
  async function logout() {
    try { await authenticated('api/session', { method: 'DELETE' }); forget(); report('已退出当前页面，代理运行和账号关联保持原样。'); }
    catch { forget(); report('退出结果尚未确认，恢复连接后请再次退出。'); }
  }
  function bridge(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++bridgeId;
      const timer = setTimeout(() => { pendingBridge.delete(id); reject(new Error('BRIDGE_UNAVAILABLE')); }, 1800);
      pendingBridge.set(id, { resolve, reject, timer });
      parent.postMessage({ magpie: 1, id, method, params }, '*');
    });
  }
  addEventListener('message', event => {
    if (event.source !== parent || event.data?.magpie !== 1) return;
    if (event.data.event === 'visibility') { shown = Boolean(event.data.data?.visible); return; }
    const reply = event.data, pending = pendingBridge.get(reply.id);
    if (!pending || !Object.hasOwn(reply, 'result') && !Object.hasOwn(reply, 'error')) return;
    pendingBridge.delete(reply.id); clearTimeout(pending.timer);
    if (reply.error) pending.reject(new Error('BRIDGE_UNAVAILABLE')); else pending.resolve(reply.result);
  });
  get('open-in-browser').addEventListener('change', async () => {
    dirtyPreference = true;
    if (session) {
      try { await savePreference(); report('打开方式已保存，下次打开时生效。'); }
      catch { report('打开方式尚未保存，请恢复连接后重试。'); }
    }
  });
  get('open-management').addEventListener('click', () => {
    if (!get('open-in-browser').checked) {
      get('auth-password').focus();
      report('请在下方登录并继续使用 Magpie 内嵌管理页面。'); return;
    }
    if (!bridgeReady || bridgeRemote) { report('当前宿主不支持此打开方式，请继续在 Magpie 内使用。'); return; }
    const here = new URL(location.href);
    if (here.protocol !== 'http:' || here.hostname !== '127.0.0.1' || here.username || here.password) {
      report('无法确认同机服务地址，请继续在 Magpie 内使用。'); return;
    }
    // Send on the actual click, before awaiting any persistence or network work.
    bridge('url.open', { url: `${here.origin}/browser/#prefer-browser` }).then(() => report('已请求在系统浏览器打开。'), () => {
      get('browser-address').textContent = `${here.origin}/browser/`;
      get('browser-fallback').hidden = false;
      report('宿主暂不支持直接打开，可手动打开下方本机地址，或继续内嵌使用。');
    });
  });
  get('auth-login').addEventListener('click', login);
  get('auth-password').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); login(); } });
  get('auth-setup').addEventListener('click', setup);
  get('show-auth-recovery').addEventListener('click', () => { get('setup-panel').hidden = false; });
  get('auth-logout-all').addEventListener('click', () => { get('all-sessions-panel').hidden = false; });
  get('auth-revoke-all').addEventListener('click', async () => {
    const value = get('auth-revoke-password').value; get('auth-revoke-password').value = '';
    if (!get('auth-revoke-confirm').checked) { report('请先确认退出全部页面。'); return; }
    try {
      await authenticated('api/auth/logout-all', json({ password: value, confirm: true }));
      get('all-sessions-panel').hidden = true; get('auth-revoke-confirm').checked = false;
      forget(); report('已退出全部页面，代理运行和账号关联保持原样。');
    } catch (error) { report(errorMessage(error)); }
  });
  globalThis.mpsAuthorization = Object.freeze({
    get active() { return Boolean(session); },
    get browser() { return browser; },
    get visible() { return shown && !document.hidden; },
    options, logout,
    expire() { forget(); report('登录已失效，请重新输入管理密码。'); },
    async recover() {
      if (!session) return false;
      try {
        if (!browser) {
          const result = await raw('api/auth/renew', json({ renewal }));
          if (!session || result.id !== session.id) return false;
          accessToken = result.token; accessExpires = result.accessExpires;
        }
        await authenticated('api/auth/session');
        return true;
      } catch (error) {
        if (error.status === 401) { forget(); report('登录已失效，请重新输入管理密码。'); return false; }
        throw error;
      }
    },
    onChange(listener) { listeners.add(listener); if (session) listener(session); },
  });
  (async () => {
    const attempt = authGeneration;
    try {
      const state = await raw('api/auth/status');
      if (attempt !== authGeneration) return;
      if (!state.enabled) { get('authorization-panel').hidden = true; get('legacy-pairing').hidden = false; return; }
      initialized = state.initialized;
      get('authorization-panel').hidden = false;
      get('open-in-browser').checked = state.openInBrowser;
      if (browser && location.hash === '#prefer-browser') {
        get('open-in-browser').checked = true; dirtyPreference = true;
        history.replaceState(null, '', location.pathname);
      }
      get('remember-choice').hidden = !browser;
      get('open-management').hidden = browser;
      showLogin();
      if (browser) {
        get('opening-help').textContent = '此选项控制下次从 Magpie 打开的方式。浏览器登录状态单独管理。';
        try { const restored = await raw('api/auth/session'); if (attempt === authGeneration) await accept(restored); } catch (error) { if (error.status !== 401) report(errorMessage(error)); }
      } else if (parent !== globalThis) {
        try {
          const hello = await bridge('hello'); bridgeReady = true; bridgeRemote = Boolean(hello?.service);
          if (bridgeRemote) {
            get('open-in-browser').disabled = true;
            get('opening-help').textContent = 'Magpie Web 保留内嵌管理，暂不自动打开查看者电脑上的本地服务。';
          }
        } catch { report('已打开管理页面，当前宿主暂未提供浏览器打开能力。'); }
      }
    } catch { report('无法读取登录状态，请确认后台可用后重新打开。'); }
  })();
})();
