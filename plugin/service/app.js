(() => {
  let token;
  let busy = false;
  let generation = 0;
  const form = document.getElementById('pair-form');
  const code = document.getElementById('code');
  const status = document.getElementById('status');
  const refresh = document.getElementById('refresh');
  const disconnect = document.getElementById('disconnect');
  function reset(message) {
    generation++;
    token = undefined;
    code.value = '';
    form.hidden = false;
    refresh.hidden = disconnect.hidden = true;
    status.textContent = message;
  }
  async function call(path, options = {}) {
    const response = await fetch(path, {
      ...options, credentials: 'omit', cache: 'no-store', redirect: 'error',
    });
    if (!response.ok) {
      const error = new Error('REQUEST_FAILED');
      error.status = response.status;
      throw error;
    }
    return response.json();
  }
  async function readState() {
    const current = token;
    try {
      const state = await call('api/state', { headers: { Authorization: `Bearer ${current}` } });
      if (token !== current) return;
      if (state.status !== 'paired') throw new Error('INVALID_STATE');
      status.textContent = '配对成功，已通过身份验证读取连接状态。';
    } catch (error) {
      if (token !== current) return;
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
