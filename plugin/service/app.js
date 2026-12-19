(() => {
  let token;
  let busy = false;
  let generation = 0;
  const form = document.getElementById('pair-form');
  const code = document.getElementById('code');
  const status = document.getElementById('status');
  const refresh = document.getElementById('refresh');
  const disconnect = document.getElementById('disconnect');
  const profile = document.getElementById('profile');
  function clearProfile() {
    profile.hidden = true;
    document.getElementById('profile-summary').textContent = '';
    for (const id of ['sources', 'nodes', 'exits']) document.getElementById(id).replaceChildren();
  }
  function showList(id, entries, describe) {
    const list = document.getElementById(id);
    const items = entries.length ? entries.map(describe) : ['暂无记录'];
    list.replaceChildren(...items.map(text => {
      const item = document.createElement('li');
      item.textContent = text;
      return item;
    }));
  }
  function showProfile(data) {
    if (data.profile !== 'default' || data.runtimeObserved !== false ||
        !['sources', 'nodes', 'groups', 'exits'].every(name => Array.isArray(data[name])))
      throw new Error('INVALID_PROFILE');
    document.getElementById('profile-summary').textContent =
      `订阅 ${data.sources.length} · 节点 ${data.nodes.length} · 出口 ${data.exits.length}。运行状态尚未接入。`;
    showList('sources', data.sources, row => `${row.name} · ${row.status}`);
    showList('nodes', data.nodes, row => `${row.name} · ${row.protocol}`);
    showList('exits', data.exits, row =>
      `${row.name} · ${row.nodeName} · 127.0.0.1 端口 ${row.port} · ${row.enabled ? '期望启用' : '期望停用'}`);
    profile.hidden = false;
  }
  function reset(message) {
    generation++;
    token = undefined;
    code.value = '';
    form.hidden = false;
    refresh.hidden = disconnect.hidden = true;
    clearProfile();
    status.textContent = message;
  }
  async function call(path, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(path, {
        ...options, credentials: 'omit', cache: 'no-store', redirect: 'error', signal: controller.signal,
      });
      if (!response.ok) {
        const error = new Error('REQUEST_FAILED');
        error.status = response.status;
        throw error;
      }
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }
  async function readState() {
    const current = token;
    const attempt = ++generation;
    clearProfile();
    try {
      const state = await call('api/state', { headers: { Authorization: `Bearer ${current}` } });
      if (token !== current || attempt !== generation) return;
      if (state.status !== 'paired') throw new Error('INVALID_STATE');
      if (state.profileConnected) {
        const data = await call('api/profile', { headers: { Authorization: `Bearer ${current}` } });
        if (token !== current || attempt !== generation) return;
        showProfile(data);
      }
      status.textContent = '配对成功，已通过身份验证读取连接状态。';
    } catch (error) {
      if (token !== current || attempt !== generation) return;
      reset(error.status === 401 ? '连接已失效，请重新配对。' : '读取失败，请重新配对。');
    }
  }
  async function connect() {
    if (busy) return;
    busy = true;
    const attempt = ++generation;
    try {
      const entered = code.value;
      code.value = '';
      const result = await call('api/pair', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: entered }),
      });
      if (attempt !== generation) return;
      if (!/^[A-Za-z0-9_-]{43}$/.test(result.token)) throw new Error('INVALID_SESSION');
      token = result.token;
      form.hidden = true;
      refresh.hidden = disconnect.hidden = false;
      await readState();
    } catch {
      if (attempt === generation) reset('配对失败，配对码可能已过期或已使用。请生成新码后重试。');
    } finally { busy = false; }
  }
  document.getElementById('connect').addEventListener('click', connect);
  code.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); connect(); }
  });
  refresh.addEventListener('click', () => readState());
  disconnect.addEventListener('click', async () => {
    const old = token;
    reset('已断开连接。');
    try {
      await call('api/session', { method: 'DELETE', headers: { Authorization: `Bearer ${old}` } });
    } catch { /* The local credential has already been discarded. */ }
  });
  document.getElementById('connect').disabled = false;
})();
