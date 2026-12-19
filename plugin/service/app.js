(() => {
  let token;
  let scope = 'read';
  let snapshot;
  let writing = false;
  const selectionValues = new Map();
  const choiceKey = (id, row) => id === 'node-select' ? `${row.source}/${row.revision}/${row.id}` : row.id;
  // Memory-only receipt. A lost response must never cause an automatic replay.
  // Keep uncertainty across disconnect/re-pair in this document.
  let unresolved;
  const element = id => document.getElementById(id);
  const actionIds = ['source-add', 'source-rename', 'source-update', 'source-delete',
    'source-import', 'source-refresh', 'exit-create', 'exit-replace', 'exit-delete'];
  function updateControls() {
    element('management').hidden = scope !== 'manage' || !snapshot;
    for (const id of actionIds) element(id).disabled = writing || Boolean(unresolved) || !snapshot;
    element('operation-recovery').hidden = !unresolved;
    element('operation-check').disabled = !token || scope !== 'manage' || writing || !unresolved;
    element('operation-dismiss').disabled = !snapshot || !unresolved?.unknown;
    refresh.disabled = writing;
  }
  function clearInputs() {
    for (const id of ['source-url', 'source-input', 'source-name', 'exit-name', 'exit-port']) element(id).value = '';
    for (const id of ['source-confirm', 'exit-confirm', 'operation-reviewed']) element(id).checked = false;
  }
  function choices(id, rows, describe) {
    const select = element(id);
    const previous = select.value || selectionValues.get(id);
    select.replaceChildren(...rows.map(row => {
      const option = document.createElement('option');
      option.value = choiceKey(id, row);
      option.textContent = describe(row);
      return option;
    }));
    select.value = rows.some(row => choiceKey(id, row) === previous)
      ? previous : rows.length ? choiceKey(id, rows[0]) : '';
    selectionValues.set(id, select.value);
  }
  let busy = false;
  let generation = 0;
  const form = document.getElementById('pair-form');
  const code = document.getElementById('code');
  const status = document.getElementById('status');
  const refresh = document.getElementById('refresh');
  const disconnect = document.getElementById('disconnect');
  const profile = document.getElementById('profile');
  function clearProfile() {
    snapshot = undefined;
    profile.hidden = true;
    for (const id of ['source-select', 'node-select', 'exit-select']) {
      if (element(id).value) selectionValues.set(id, element(id).value);
      element(id).replaceChildren();
    }
    updateControls();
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
    snapshot = data;
    choices('source-select', data.sources, row => row.name);
    choices('node-select', data.nodes, row => `${row.name} · ${row.protocol}`);
    choices('exit-select', data.exits, row => `${row.name} · ${row.enabled ? '期望启用' : '期望停用'}`);
    profile.hidden = false;
    updateControls();
  }
  function reset(message) {
    generation++;
    token = undefined;
    scope = 'read';
    clearInputs();
    code.value = '';
    form.hidden = false;
    refresh.hidden = disconnect.hidden = true;
    clearProfile();
    selectionValues.clear();
    status.textContent = message;
  }
  async function call(path, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), path === 'api/operations' ? 20000 : 15000);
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
      status.textContent = scope === 'manage'
        ? '配对成功，已获得订阅和停用出口配置管理权限。'
        : '配对成功，当前为只读权限。';
      updateControls();
      return true;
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
      if (result.scope !== undefined && !['read', 'manage'].includes(result.scope)) throw new Error('INVALID_SCOPE');
      scope = result.scope ?? 'read';
      form.hidden = true;
      refresh.hidden = disconnect.hidden = false;
      await readState();
    } catch {
      if (attempt === generation) reset('配对失败，配对码可能已过期或已使用。请生成新码后重试。');
    } finally { busy = false; }
  }
  function selectedSource() {
    const row = snapshot?.sources.find(row => row.id === element('source-select').value);
    if (!row || element('source-select').value === '') throw new Error('请选择订阅。');
    return { source: row.id, generation: row.generation };
  }
  function selectedExit() {
    const row = snapshot?.exits.find(row => row.id === element('exit-select').value);
    if (!row || element('exit-select').value === '') throw new Error('请选择出口。');
    return { exit: row.id, generation: row.generation };
  }
  function selectedNode() {
    const row = snapshot?.nodes.find(row => choiceKey('node-select', row) === element('node-select').value);
    if (!row || element('node-select').value === '') throw new Error('请选择节点。');
    return { source: row.source, revision: row.revision, node: row.id };
  }
  function confirmation(id) {
    if (!element(id).checked) throw new Error('请先勾选确认。');
    return true;
  }
  function commandData(action) {
    const name = element('source-name').value.trim();
    switch (action) {
      case 'source.add': return { name, url: element('source-url').value };
      case 'source.rename': return { ...selectedSource(), name };
      case 'source.update': return { ...selectedSource(), name, url: element('source-url').value };
      case 'source.delete': return { ...selectedSource(), confirm: confirmation('source-confirm') };
      case 'source.import': return { ...selectedSource(), input: element('source-input').value };
      case 'source.refresh': return selectedSource();
      case 'exit.create': return { name: element('exit-name').value.trim(),
        port: Number(element('exit-port').value), selected: selectedNode() };
      case 'exit.replace': return { ...selectedExit(), selected: selectedNode(), confirm: confirmation('exit-confirm') };
      case 'exit.delete': return { ...selectedExit(), confirm: confirmation('exit-confirm') };
    }
    throw new Error('操作不可用。');
  }
  function operationId() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
  }
  async function finishOperation(reply) {
    if (!unresolved || reply.operation !== unresolved.operation ||
        !['completed', 'failed'].includes(reply.outcome) || reply.action !== unresolved.action ||
        (reply.outcome === 'completed' && typeof reply.result?.id !== 'string') ||
        (reply.outcome === 'failed' && !/^[A-Z][A-Z0-9_]{0,63}$/.test(reply.error ?? '')))
      throw new Error('INVALID_RECEIPT');
    const message = reply.outcome === 'completed' ? '操作已完成。' : `操作未完成（${reply.error}）。`;
    unresolved = undefined;
    element('operation-review').hidden = true;
    writing = false;
    if (await readState()) status.textContent = message;
    updateControls();
  }
  async function operate(action) {
    if (!token || scope !== 'manage' || writing || unresolved || !snapshot) return;
    let data;
    try { data = commandData(action); }
    catch (error) { status.textContent = error.message; return; }
    const current = token;
    generation++;
    const receipt = { operation: operationId(), action };
    unresolved = receipt;
    writing = true;
    clearInputs();
    element('operation-review').hidden = true;
    status.textContent = '操作进行中，请勿重复提交。';
    element('operation-status').textContent = '操作进行中，请勿重复提交。';
    updateControls();
    try {
      const reply = await call('api/operations', {
        method: 'POST', headers: { Authorization: `Bearer ${current}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...receipt, data }),
      });
      if (token !== current) return;
      await finishOperation(reply);
    } catch {
      // An HTTP error, timeout or lost response is not proof that a write failed.
      if (unresolved === receipt) {
        element('operation-status').textContent = '上次操作结果尚未确认。请查询结果，暂不能提交新操作。';
        status.textContent = '操作结果未知，不会自动重试。';
      }
    } finally { writing = false; updateControls(); }
  }
  for (const id of actionIds) element(id).addEventListener('click', () => operate(id.replace('-', '.')));
  element('operation-check').addEventListener('click', async () => {
    if (!token || scope !== 'manage' || !unresolved || writing) return;
    const current = token, receipt = unresolved;
    writing = true;
    updateControls();
    try {
      const reply = await call('api/operations/status', {
        method: 'POST', headers: { Authorization: `Bearer ${current}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: receipt.operation }),
      });
      if (token !== current || unresolved !== receipt) return;
      if (reply.operation !== receipt.operation) throw new Error('INVALID_RECEIPT');
      if (reply.outcome === 'pending') {
        element('operation-status').textContent = '后台仍在执行。请稍后再次查询，不会重复提交。';
      } else if (reply.outcome === 'unknown') {
        receipt.unknown = true;
        // Read the latest view before allowing the user to acknowledge an unknown receipt.
        if (await readState()) {
          element('operation-review').hidden = false;
          element('operation-status').textContent = '没有可用回执，请核对最新配置。操作可能已经完成。';
        }
      } else await finishOperation(reply);
    } catch {
      element('operation-status').textContent = '查询失败。请重新配对后再次查询，不能据此判断操作失败。';
    } finally { writing = false; updateControls(); }
  });
  element('operation-dismiss').addEventListener('click', () => {
    if (writing || !snapshot || !unresolved?.unknown || !element('operation-reviewed').checked) return;
    unresolved = undefined;
    element('operation-review').hidden = true;
    element('operation-reviewed').checked = false;
    status.textContent = '已结束本次核对。后续操作需要重新点击，不会重放上次请求。';
    updateControls();
  });
  document.getElementById('connect').addEventListener('click', connect);
  code.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); connect(); }
  });
  refresh.addEventListener('click', () => { if (!writing) return readState(); });
  disconnect.addEventListener('click', async () => {
    const old = token;
    reset('已断开连接。');
    try {
      await call('api/session', { method: 'DELETE', headers: { Authorization: `Bearer ${old}` } });
    } catch { /* The local credential has already been discarded. */ }
  });
  updateControls();
  document.getElementById('connect').disabled = false;
})();
