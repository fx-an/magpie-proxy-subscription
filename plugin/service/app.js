(() => {
  let token;
  let scope = 'read';
  let capabilities = [];
  const viewListeners = new Set();
  const authorization = globalThis.mpsAuthorization;
  const manages = () => scope === 'unified' ? capabilities.includes('profile.manage') : ['manage', 'operate'].includes(scope);
  const operates = () => scope === 'unified' ? capabilities.includes('runtime.operate') : scope === 'operate';
  const accounts = () => scope === 'unified' ? capabilities.includes('accounts.bind') : scope === 'accounts';
  const writes = () => manages() || operates() || accounts();
  let snapshot;
  let writing = false;
  let accountObservation, accountBinding, accountPreview;
  const accountActions = new Map([
    ['account-observe', 'account.observe'], ['binding-create', 'binding.create'],
    ['binding-preview-change', 'binding.previewChange'], ['binding-preview-restore', 'binding.previewRestore'],
    ['binding-apply', 'binding.apply'], ['binding-reconcile', 'binding.reconcile'], ['binding-release', 'binding.release'],
  ]);
  const isAccountAction = action => action.startsWith('account.') || action.startsWith('binding.');
  const selectionValues = new Map();
  const choiceKey = (id, row) => ['node-select', 'runtime-node-select'].includes(id) ? `${row.source}/${row.revision}/${row.id}` : row.id;
  // Memory-only receipt. A lost response must never cause an automatic replay.
  // Keep uncertainty across disconnect/re-pair in this document.
  let unresolved;
  const element = id => document.getElementById(id);
  const accountProvider = () => element('account-provider').value.trim() || 'codex';
  const actionIds = ['source-add', 'source-rename', 'source-update', 'source-delete',
    'source-import', 'source-refresh', 'exit-create', 'exit-replace', 'exit-delete'];
  const runtimeActionIds = ['core-import', 'core-activate', 'exit-enable', 'exit-disable', 'exit-switch',
    'source-schedule', 'schedule-start', 'schedule-stop', 'runtime-reset'];
  function updateControls() {
    element('management').hidden = !manages() || !snapshot;
    for (const id of actionIds) element(id).disabled = writing || Boolean(unresolved) || !snapshot;
    element('runtime-management').hidden = !operates() || !snapshot?.backend;
    for (const id of runtimeActionIds) element(id).disabled = writing || Boolean(unresolved) || !snapshot?.backend;
    element('account-management').hidden = !accounts() || !snapshot?.accountsAvailable;
    element('account-target').disabled = writing || Boolean(unresolved);
    element('account-provider').disabled = writing || Boolean(unresolved);
    element('account-exit-select').disabled = writing || Boolean(unresolved);
    for (const id of accountActions.keys())
      element(id).disabled = writing || Boolean(unresolved) || !snapshot?.accountsAvailable || !accounts();
    if (!writing && !unresolved && accounts() && snapshot?.accountsAvailable) {
      element('binding-create').disabled = !accountObservation || Boolean(accountBinding);
      element('binding-preview-change').disabled = !accountBinding || accountBinding.pending || accountBinding.needsReview;
      element('binding-preview-restore').disabled = !accountBinding ||
        !['configObserved', 'restored'].includes(accountBinding.phase) || accountBinding.pending || accountBinding.needsReview;
      element('binding-apply').disabled = !accountPreview;
      element('binding-reconcile').disabled = !accountBinding?.pending;
      element('binding-release').disabled = !accountBinding || accountBinding.pending || accountBinding.needsReview;
    }
    element('operation-recovery').hidden = !unresolved;
    element('operation-check').disabled = !token || !writes() || writing || !unresolved;
    element('operation-dismiss').disabled = !snapshot || !unresolved?.unknown;
    refresh.disabled = writing;
    for (const listener of viewListeners) listener();
  }
  function clearInputs() {
    for (const id of ['source-url', 'source-input', 'source-name', 'exit-name', 'exit-port', 'core-file']) element(id).value = '';
    for (const id of ['source-confirm', 'exit-confirm', 'operation-reviewed', 'core-confirm', 'runtime-confirm', 'schedule-confirm']) element(id).checked = false;
    element('account-confirm').checked = false;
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
  let reconnectTimer, reconnectDelay = 1000;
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
    for (const id of ['source-select', 'node-select', 'exit-select', 'core-select', 'runtime-exit-select', 'runtime-node-select', 'schedule-source-select', 'account-exit-select']) {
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
    if (data.profile !== 'default' || typeof data.runtimeObserved !== 'boolean' ||
        !['sources', 'nodes', 'groups', 'exits'].every(name => Array.isArray(data[name])))
      throw new Error('INVALID_PROFILE');
    document.getElementById('profile-summary').textContent =
      `订阅 ${data.sources.length} · 节点 ${data.nodes.length} · 出口 ${data.exits.length}。${data.runtimeObserved ? '已接入本宿主运行观察，未观察的出口不能视为已停止。' : '运行状态尚未接入。'}`;
    showList('sources', data.sources, row => `${row.name} · ${row.status}`);
    showList('nodes', data.nodes, row => `${row.name} · ${row.protocol}`);
    showList('exits', data.exits, row =>
      `${row.name} · ${row.nodeName} · 127.0.0.1 端口 ${row.port} · ${row.enabled ? '期望启用' : '期望停用'}${data.runtimeObserved ? ` · ${data.runtime.find(item => item.exit === row.id)?.state ?? '未观察'}` : ''}`);
    snapshot = data;
    choices('source-select', data.sources, row => row.name);
    choices('node-select', data.nodes, row => `${row.name} · ${row.protocol}`);
    choices('exit-select', data.exits, row => `${row.name} · ${row.enabled ? '期望启用' : '期望停用'}`);
    choices('account-exit-select', data.exits, row => `${row.name} · ${row.enabled ? '期望启用' : '期望停用'}`);
    if (data.backend) {
      const core = data.backend.core;
      const platform = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[core.platform] ?? core.platform;
      element('core-summary').textContent = `Mihomo ${core.version} · ${platform} ${core.arch === 'arm64' ? 'ARM64' : core.arch}`;
      element('core-archive').textContent = `${core.archive.name} · ${core.archive.size} 字节 · SHA-256 ${core.archive.sha256}`;
      element('schedule-summary').textContent = `当前宿主调度器${data.backend.scheduler.running ? '运行中' : '已停止'}`;
      choices('core-select', core.artifacts, row => `${row.version} · ${row.platform}/${row.arch}${row.active ? ' · 已选择' : ''}`);
      choices('runtime-exit-select', data.exits, row => `${row.name} · ${row.enabled ? '期望启用' : '期望停用'}`);
      choices('runtime-node-select', data.nodes, row => `${row.name} · ${row.protocol}`);
      choices('schedule-source-select', data.sources, row => `${row.name} · 间隔 ${row.refresh_interval_ms / 60000} 分钟`);
    }
    profile.hidden = false;
    renderAccount();
    updateControls();
  }
  function reset(message) {
    clearTimeout(reconnectTimer); reconnectTimer = undefined; reconnectDelay = 1000;
    generation++;
    token = undefined;
    scope = 'read'; capabilities = [];
    clearInputs();
    code.value = '';
    form.hidden = false;
    refresh.hidden = disconnect.hidden = true;
    clearProfile();
    selectionValues.clear();
    accountObservation = accountBinding = accountPreview = undefined;
    element('account-target').value = '';
    element('account-provider').value = 'codex';
    renderAccount();
    status.textContent = message;
  }
  async function call(path, options = {}, timeoutMs = path === 'api/operations' ? 60000 : 15000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const secured = authorization?.active ? await authorization.options(path, options) : options;
      const response = await fetch(path, {
        ...secured, credentials: secured.credentials ?? 'omit', cache: 'no-store', redirect: 'error', signal: controller.signal,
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
  async function readState(retried = false) {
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
      clearTimeout(reconnectTimer); reconnectTimer = undefined; reconnectDelay = 1000;
      status.textContent = scope === 'unified' ? '已连接本机管理服务。' : scope === 'operate'
        ? '配对成功，已获得配置与运行管理权限。' : scope === 'manage'
        ? '配对成功，已获得订阅和停用出口配置管理权限。'
        : scope === 'accounts' ? '配对成功，当前仅有 Codex 账号代理管理权限。'
        : '配对成功，当前为只读权限。';
      updateControls();
      return true;
    } catch (error) {
      if (token !== current || attempt !== generation) return;
      if (authorization?.active) {
        if (error.status === 401) {
          if (retried) { authorization.expire(); return; }
          try { if (await authorization.recover()) return readState(true); else return; }
          catch { /* A transient renewal failure keeps the memory credential for retry. */ }
        }
        for (const id of ['source-url', 'source-input', 'core-file']) element(id).value = '';
        status.textContent = '服务暂时不可用，正在重连。未决操作不会自动重发。';
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined;
          if (token === current && !writing && authorization.visible !== false) readState();
          else if (token === current) reconnectTimer = setTimeout(() => readState(), 30000);
        }, reconnectDelay);
        reconnectDelay = Math.min(30000, reconnectDelay * 2);
      } else reset(error.status === 401 ? '连接已失效，请重新连接。' : '读取失败，请恢复连接后重试。');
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
      if (result.scope !== undefined && !['read', 'manage', 'operate', 'accounts'].includes(result.scope)) throw new Error('INVALID_SCOPE');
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
  function selectedExit(selectId = 'exit-select') {
    const row = snapshot?.exits.find(row => row.id === element(selectId).value);
    if (!row || element(selectId).value === '') throw new Error('请选择出口。');
    return { exit: row.id, generation: row.generation };
  }
  function selectedNode(selectId = 'node-select') {
    const row = snapshot?.nodes.find(row => choiceKey(selectId, row) === element(selectId).value);
    if (!row || element(selectId).value === '') throw new Error('请选择节点。');
    return { source: row.source, revision: row.revision, node: row.id };
  }
  function confirmation(id) {
    if (!element(id).checked) throw new Error('请先勾选确认。');
    return true;
  }
  function commandData(action) {
    const name = element('source-name').value.trim();
    switch (action) {
      case 'account.observe': return { target: element('account-target').value.trim(),
        ...(accountProvider() !== 'codex' ? { provider: accountProvider() } : {}) };
      case 'binding.create':
        if (!accountObservation || accountObservation.target !== element('account-target').value.trim() ||
            accountObservation.provider !== accountProvider())
          throw new Error('请先读取并核对当前账号。');
        return { target: accountObservation.target, reviewedScope: accountObservation.scope,
          ...(accountObservation.provider !== 'codex' ? { provider: accountObservation.provider } : {}),
          exit: selectedExit('account-exit-select').exit, exitGeneration: selectedExit('account-exit-select').generation };
      case 'binding.previewChange':
        if (!accountBinding) throw new Error('请先建立或读取本地绑定。');
        return { binding: accountBinding.binding, generation: accountBinding.generation,
          exit: selectedExit('account-exit-select').exit, exitGeneration: selectedExit('account-exit-select').generation };
      case 'binding.previewRestore':
      case 'binding.reconcile':
      case 'binding.release':
        if (!accountBinding) throw new Error('请先读取本地绑定。');
        return { binding: accountBinding.binding, generation: accountBinding.generation,
          ...(action === 'binding.release' ? { confirm: confirmation('account-confirm') } : {}) };
      case 'binding.apply':
        if (!accountPreview || accountPreview.target !== element('account-target').value.trim() ||
            accountPreview.provider !== accountProvider())
          throw new Error('请先重新生成账号预览。');
        return { preview: accountPreview.preview, confirm: confirmation('account-confirm') };
      case 'source.add': return { name, url: element('source-url').value };
      case 'source.rename': return { ...selectedSource(), name };
      case 'source.update': return { ...selectedSource(), name, url: element('source-url').value };
      case 'source.delete': return { ...selectedSource(), confirm: confirmation('source-confirm') };
      case 'source.import': return { ...selectedSource(), input: element('source-input').value };
      case 'source.refresh': return selectedSource();
      case 'exit.create': return { name: element('exit-name').value.trim(),
        port: Number(element('exit-port').value), selected: selectedNode() };
      case 'exit.replace': return { ...selectedExit(), selected: selectedNode(), confirm: confirmation('exit-confirm') };
      case 'core.activate': {
        const artifact = element('core-select').value;
        if (!snapshot.backend.core.artifacts.some(row => row.id === artifact)) throw new Error('请先导入并选择内核。');
        return { artifact, generation: snapshot.backend.core.active.generation, confirm: confirmation('core-confirm') };
      }
      case 'core.import': return coreFileData();
      case 'exit.enable':
      case 'exit.disable': return { ...selectedExit('runtime-exit-select'), confirm: confirmation('runtime-confirm') };
      case 'exit.switch': return { ...selectedExit('runtime-exit-select'), selected: selectedNode('runtime-node-select'),
        confirm: confirmation('runtime-confirm') };
      case 'source.schedule': {
        const row = snapshot.sources.find(row => row.id === element('schedule-source-select').value);
        if (!row) throw new Error('请选择订阅。');
        const minutes = Number(element('schedule-interval').value);
        if (!Number.isInteger(minutes) || minutes < 0 || minutes > 10080) throw new Error('请输入 0 至 10080 的整数分钟。');
        return { source: row.id, generation: row.generation, intervalMs: minutes * 60000 };
      }
      case 'runtime.reset': return { confirm: confirmation('runtime-confirm') };
      case 'schedule.start':
      case 'schedule.stop': return { confirm: confirmation('schedule-confirm') };
      case 'exit.delete': return { ...selectedExit(), confirm: confirmation('exit-confirm') };
    }
    throw new Error('操作不可用。');
  }
  async function coreFileData() {
    const confirm = confirmation('core-confirm');
    const file = element('core-file').files?.[0];
    if (!file || file.size !== snapshot.backend.core.archive.size) throw new Error('请选择大小匹配的官方归档。');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const chunks = [];
    for (let offset = 0; offset < bytes.length; offset += 16384)
      chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 16384)));
    return { archive: btoa(chunks.join('')), confirm };
  }
  function operationId() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
  }
  function renderAccount() {
    const phases = { draft: '草稿', applying: '保存待核对', configObserved: '配置已读回',
      restored: '原代理已恢复', conflict: '存在冲突', unknown: '结果未知' };
    const kinds = { inherit: '继承 Magpie 设置', proxy: '已有代理', unknown: '未知' };
    element('account-summary').textContent = accountObservation
      ? `${accountObservation.provider} · ${accountObservation.target} · ${accountBinding ? `${phases[accountBinding.phase] ?? '需要核对'} · 记录版本 ${accountBinding.generation}` : `当前为${kinds[accountObservation.currentKind] ?? '未知代理状态'} · 尚无本地绑定`} · 出口健康未验证。`
      : '尚未读取账号。';
    element('account-preview').textContent = accountPreview
      ? `${accountPreview.operation === 'restore' ? `将恢复为${kinds[accountPreview.restoresKind] ?? '原代理'}` : '将绑定到所选出口'}。预览两分钟内有效，尚未写入 Magpie。`
      : '';
  }
  function acceptAccountResult(action, result) {
    if (action === 'account.observe') {
      accountObservation = { target: element('account-target').value.trim(), provider: result.provider ?? accountProvider(),
        scope: result.scope, currentKind: result.currentKind };
      accountBinding = result.bindingState ?? undefined;
      accountPreview = undefined;
    } else if (action === 'binding.release') {
      accountBinding = accountPreview = accountObservation = undefined;
    } else {
      if (result.binding) accountBinding = result;
      accountPreview = result.preview
        ? { ...result, target: element('account-target').value.trim(), provider: accountProvider() } : undefined;
    }
    renderAccount();
  }
  async function finishOperation(reply) {
    if (!unresolved || reply.operation !== unresolved.operation ||
        !['completed', 'failed'].includes(reply.outcome) || reply.action !== unresolved.action ||
        (reply.outcome === 'completed' && typeof reply.result?.id !== 'string') ||
        (reply.outcome === 'failed' && !/^[A-Z][A-Z0-9_]{0,63}$/.test(reply.error ?? '')))
      throw new Error('INVALID_RECEIPT');
    const partial = ['partial', 'not_applied', 'unknown', 'conflict'].includes(reply.result?.outcome);
    const accountAction = isAccountAction(reply.action);
    if (accountAction && reply.action !== 'account.list' && reply.outcome === 'completed') acceptAccountResult(reply.action, reply.result);
    if (accountAction && reply.outcome === 'failed') accountPreview = undefined;
    const message = reply.outcome === 'failed' ? `操作未完成（${reply.error}）。`
      : partial ? accountAction ? '配置结果未知或存在冲突，请只读核对，不会自动重试。'
        : '配置与运行状态尚未确认一致，请核对最新状态。'
      : accountAction ? reply.result?.outcome === 'confirmed' ? '账号配置已读回确认，出口健康与实际流量未验证。'
        : reply.result?.preview ? '预览已生成，尚未保存。' : '账号操作已完成。'
      : '操作已完成。';
    unresolved = undefined;
    element('operation-review').hidden = true;
    writing = false;
    if (await readState()) status.textContent = message;
    updateControls();
  }
  async function operate(action, supplied, onProgress) {
    if (!token || !writes() || writing || unresolved || !snapshot) return;
    if (isAccountAction(action) ? !accounts() : !manages() && !operates()) return;
    if ((runtimeActionIds.includes(action.replace('.', '-')) || ['core.download','node.test','node.batch','exit.test'].includes(action)) && !operates()) return;
    let data;
    const current = token;
    writing = true;
    status.textContent = '正在准备操作。';
    updateControls();
    try { data = supplied === undefined ? await commandData(action) : supplied; }
    catch (error) { status.textContent = error.message; writing = false; updateControls(); return; }
    if (token !== current) { writing = false; updateControls(); return; }
    generation++;
    const receipt = { operation: operationId(), action };
    let acknowledge;
    Object.defineProperty(receipt, 'accepted', { value: new Promise(resolve => { acknowledge = resolve; }) });
    unresolved = receipt;
    writing = true;
    clearInputs();
    element('operation-review').hidden = true;
    status.textContent = '操作进行中，请勿重复提交。';
    element('operation-status').textContent = '操作进行中，请勿重复提交。';
    updateControls();
    try {
      let reply = await call('api/operations', {
        method: 'POST', headers: { Authorization: `Bearer ${current}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...receipt, data }),
      }, action === 'core.download' ? 195000 : 60000);
      acknowledge(reply.operation === receipt.operation && ['pending', 'completed', 'failed'].includes(reply.outcome));
      if (action === 'core.download') {
        const deadline = Date.now() + 195000;
        while (reply.operation === receipt.operation && reply.outcome === 'pending') {
          if (Date.now() >= deadline) throw new Error('DOWNLOAD_STATUS_TIMEOUT');
          await new Promise(resolve => setTimeout(resolve, 1000));
          if (token !== current || unresolved !== receipt) return;
          reply = await call('api/operations/status', {
            method: 'POST', headers: { Authorization: `Bearer ${current}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ operation: receipt.operation }),
          });
        }
      }
      if (action === 'node.batch') {
        const expected = new Set(data.selected.map(row =>
          `node/${row.source}/${row.revision}/${row.node}${data.group === undefined ? '' : `/group/${data.group}`}`));
        const seen = new Set();
        const accept = results => {
          if (!Array.isArray(results) || results.length > data.selected.length) throw new Error('INVALID_RECEIPT');
          for (const row of results) {
            if (!expected.has(row.id) || !['passed', 'failed'].includes(row.status) ||
                !Number.isSafeInteger(row.checkedAt) ||
                (row.status === 'passed' ? !Number.isInteger(row.latencyMs) || row.latencyMs < 1 || row.latencyMs > 65535 || row.error !== null
                  : row.latencyMs !== null || !['TEST_TIMEOUT', 'TEST_TLS_FAILED', 'TEST_RESPONSE_INVALID', 'TEST_CONNECTION_FAILED'].includes(row.error)))
              throw new Error('INVALID_RECEIPT');
          }
          const fresh = results.filter(row => !seen.has(row.id));
          for (const row of fresh) seen.add(row.id);
          if (snapshot?.backend) {
            const measurements = new Map(snapshot.backend.tests?.map(row => [row.id, row]) ?? []);
            for (const row of fresh) measurements.set(row.id, row);
            snapshot = { ...snapshot, backend: { ...snapshot.backend, tests: [...measurements.values()] } };
          }
          onProgress?.({ completed: seen.size, results: fresh });
          updateControls();
        };
        while (reply.operation === receipt.operation && reply.outcome === 'pending') {
          await new Promise(resolve => setTimeout(resolve, 200));
          if (token !== current || unresolved !== receipt) return;
          reply = await call('api/operations/status', {
            method: 'POST', headers: { Authorization: `Bearer ${current}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ operation: receipt.operation, after: seen.size }),
          });
          if (token !== current || unresolved !== receipt) return;
          if (reply.operation !== receipt.operation) throw new Error('INVALID_RECEIPT');
          if (reply.outcome === 'pending' && reply.progress) {
            const progress = reply.progress;
            if (progress.total !== data.selected.length || progress.after !== seen.size ||
                !Array.isArray(progress.results) || progress.completed !== seen.size + progress.results.length ||
                progress.completed > progress.total || new Set(progress.results.map(row => row.id)).size !== progress.results.length ||
                progress.results.some(row => seen.has(row.id))) throw new Error('INVALID_RECEIPT');
            accept(progress.results);
          }
        }
        if (reply.outcome === 'completed') accept(reply.result?.results);
      }
      if (token !== current) return;
      await finishOperation(reply);
      return reply;
    } catch {
      // An HTTP error, timeout or lost response is not proof that a write failed.
      if (unresolved === receipt) {
        if (action === 'account.list') {
          unresolved = undefined;
          status.textContent = '账号读取失败，请点击刷新重试。';
        } else {
          element('operation-status').textContent = '上次操作结果尚未确认。请查询结果，暂不能提交新操作。';
          status.textContent = '操作结果未知，不会自动重试。';
        }
      }
    } finally { acknowledge(false); writing = false; updateControls(); }
  }
  for (const id of [...actionIds, ...runtimeActionIds]) element(id).addEventListener('click', () => operate(id.replace('-', '.')));
  for (const [id, action] of accountActions) element(id).addEventListener('click', () => operate(action));
  element('account-target').addEventListener('input', () => {
    accountObservation = accountBinding = accountPreview = undefined;
    renderAccount(); updateControls();
  });
  element('account-provider').addEventListener('input', () => {
    accountObservation = accountBinding = accountPreview = undefined;
    renderAccount(); updateControls();
  });
  element('account-exit-select').addEventListener('change', () => {
    accountPreview = undefined; renderAccount(); updateControls();
  });
  element('operation-check').addEventListener('click', async () => {
    if (!token || !writes() || !unresolved || writing) return;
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
    } catch (error) {
      if (authorization?.active && error.status === 403) {
        receipt.unknown = true;
        if (await readState()) {
          element('operation-review').hidden = false;
          element('operation-status').textContent = '原会话的回执不可由新登录领取，请核对当前配置与账号未决记录后再继续。';
        }
      } else element('operation-status').textContent = '查询失败。请重新连接后再次查询，不能据此判断操作失败。';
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
    if (authorization?.active) { await authorization.logout(); return; }
    const old = token;
    reset('已断开连接。');
    try {
      await call('api/session', { method: 'DELETE', headers: { Authorization: `Bearer ${old}` } });
    } catch { /* The local credential has already been discarded. */ }
  });
  authorization?.onChange(session => {
    if (!session) { reset('已断开当前页面。'); return; }
    generation++;
    token = session.id; scope = 'unified'; capabilities = session.capabilities;
    form.hidden = true;
    refresh.hidden = disconnect.hidden = false;
    readState();
  });
  globalThis.mpsPage = Object.freeze({
    get snapshot() { return snapshot; },
    get connected() { return Boolean(token); },
    get busy() { return writing; },
    get blocked() { return Boolean(unresolved); },
    get manages() { return manages(); },
    get operates() { return operates(); },
    get accounts() { return accounts(); },
    onChange(listener) { viewListeners.add(listener); listener(); return () => viewListeners.delete(listener); },
    refresh: readState,
    selectAccount(provider, target) {
      if (writing || unresolved) throw new Error('OPERATION_PENDING');
      element('account-provider').value = provider;
      element('account-target').value = target;
      accountObservation = accountBinding = accountPreview = undefined;
      renderAccount(); updateControls();
    },
    async cancelTest() {
      if (!token || !operates() || unresolved?.action !== 'node.batch') throw new Error('OPERATION_UNAVAILABLE');
      const receipt = unresolved, current = token;
      if (!await receipt.accepted) throw new Error('OPERATION_UNKNOWN');
      if (token !== current || unresolved !== receipt) return;
      const reply = await call('api/operations/cancel', {
        method: 'POST', headers: { Authorization: `Bearer ${current}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: receipt.operation }),
      });
      if (token !== current || reply.operation !== receipt.operation) throw new Error('INVALID_RECEIPT');
    },
    async run(action, data, onProgress) {
      const reply = await operate(action, data, onProgress);
      if (!reply) throw new Error(unresolved ? 'OPERATION_UNKNOWN' : 'OPERATION_UNAVAILABLE');
      if (reply.outcome !== 'completed') throw new Error(reply.error ?? 'OPERATION_FAILED');
      if (['partial', 'not_applied', 'unknown', 'conflict'].includes(reply.result?.outcome)) throw new Error('OPERATION_UNKNOWN');
      return reply.result;
    },
    importCore: coreFileData,
  });
  updateControls();
  document.getElementById('connect').disabled = false;
})();
