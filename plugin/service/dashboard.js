// Normal product workflow. Fixed commands and durable receipts stay in app.js.
(() => {
  const get = id => document.getElementById(id), page = globalThis.mpsPage;
  let selectedSource, editingSource, updatingSnapshot;
  let view, rows = [], loadingAccounts = false, flowBusy = false, hadAccountAccess = false, pendingNode, confirmAction, returnToAssignment=false;
  const nodeKey = row => `${row.source}/${row.revision}/${row.id}`;
  let testRun, testSort = 'original', testFilter = '', groupFilter = '', displayedSource, expiryTimer;
  const scrollPositions = new Map();
  const accountKey = row => JSON.stringify([row.provider, row.target]);
  const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  const busy = () => flowBusy || loadingAccounts || page.busy || page.blocked;
  function notice(text) { get('dashboard-notice').textContent = text; get('dashboard-notice').hidden = !text; }
  function errorText(error) {
    const messages = {
      OPERATION_UNKNOWN: '操作结果尚未确认，请先核对，暂不重复提交。', OPERATION_PENDING: '正在处理其他操作，请稍候。',
      OPERATION_UNAVAILABLE: '当前操作不可用，请确认页面已连接且相关功能已开启。',
      ACCOUNT_NEEDS_REVIEW: '这个账号有待核对的配置，请先点击“核对”或在高级诊断中处理。',
      CORE_REQUIRED: '请先安装代理内核。', STALE_CATALOG: '节点已更新，请重新选择。', STALE_EXIT: '代理配置已变化，请刷新后重新选择。',
      NO_ACTIVE_CORE: '请先安装代理内核，再测试连接。', RUNTIME_NOT_RUNNING: '代理尚未运行，请先为账号启用代理。',
      TEST_CANCELLED: '测试已停止。', TEST_TIMEOUT: '连接超时', TEST_TLS_FAILED: '安全连接失败',
      TEST_CONNECTION_FAILED: '连接失败', TEST_RESPONSE_INVALID: '测试站点响应异常',
      TEST_CONFIG_FAILED: '测速配置未通过内核检查，请单独测试节点定位问题。原有代理保持不变。',
      INVALID_TEST_URL: '分组测试地址无效，请更新订阅。', UNKNOWN_GROUP: '分组已变化，请重新选择。',
      CORE_DOWNLOAD_FAILED: '内核下载失败，请检查能否访问 GitHub 后重试，也可使用离线导入。',
      CORE_DOWNLOAD_TIMEOUT: '内核下载超时，请稍后重试，或使用离线导入。',
      CORE_DOWNLOAD_CANCELLED: '内核下载已取消，尚未启用代理。',
      CORE_DOWNLOAD_BLOCKED: '下载地址或网络响应不符合要求，已停止安装。可使用离线导入。',
      INVALID_CORE_ARCHIVE: '内核文件校验未通过，未安装此文件。请重试或选择匹配的官方归档。',
      ADMIN_READBACK_CONFLICT: '账号配置发生变化，已停止保存，请刷新后核对。', ADMIN_UNSUPPORTED_DTO: '此账号配置暂不支持安全修改。',
      ADMIN_IDENTITY_UNKNOWN: '此账号当前不可配置，请核对 Magpie 中的账号状态。', ADMIN_IDENTITY_AMBIGUOUS: '账号标识重复，暂不能安全修改。',
      ADMIN_UNAUTHORIZED: '账号授权已失效，请在设置中重新连接。', RUNTIME_OWNER_UNAVAILABLE: '代理运行状态需要核对，请打开高级诊断。',
      FETCH_FAILED: '订阅更新失败，请检查订阅地址和网络。', DESTINATION_BLOCKED: '此订阅地址不可访问，请使用可公开访问的 HTTPS 订阅。',
      FETCH_TIMEOUT: '订阅下载超时，请稍后重试。', HTTP_FAILED: '订阅服务器未返回有效内容，请检查订阅是否过期。',
      INVALID_CATALOG: '订阅节点未能导入，原有节点保持不变。',
      INVALID_DOCUMENT: '订阅格式无法解析，请使用 Clash YAML 或 JSON 格式。',
      INVALID_SUBSCRIPTION: '订阅内容无法识别，请检查订阅格式。',
      INVALID_URI: '订阅中的节点链接格式错误，请检查地址、端口或编码是否完整。',
      UNSUPPORTED_URI_PROTOCOL: '此订阅含暂不支持的节点链接协议。链接格式当前支持 HTTP、SOCKS5 和 AnyTLS。',
      INVALID_BASE64: '订阅的 Base64 编码不完整或格式错误。',
      INVALID_NAME: '订阅中的名称为空、过长或包含不支持的字符。',
      INVALID_PORT: '订阅节点端口格式错误，须为 1 至 65535 的整数。',
      INVALID_SERVER: '订阅节点的服务器地址格式错误。',
      INVALID_CONNECTION: '订阅节点连接参数格式错误。',
      INVALID_SEQUENCE: '订阅列表格式错误或数量超过上限。',
      DOCUMENT_TOO_COMPLEX: '订阅结构过于复杂，未导入此订阅。',
      INVALID_GROUP_COUNT: '订阅分组数量超过上限，未导入此订阅。',
      INVALID_MEMBERS: '订阅分组的成员列表为空、格式错误或超过上限。',
      UNSUPPORTED_PROTOCOL: '订阅包含暂不支持的节点协议。当前支持 HTTP、SOCKS5、VLESS、Hysteria2 和 AnyTLS。',
      UNSUPPORTED_TRANSPORT: '此节点传输方式暂不支持。VLESS 和 AnyTLS 当前仅支持 TCP。',
      UNSUPPORTED_FIELD: '订阅节点包含暂不支持的参数，未导入此订阅。',
      UNSUPPORTED_TLS_POLICY: '节点要求跳过证书校验，当前暂不支持。',
      INVALID_NODE_OPTION: '订阅节点参数不完整或格式错误，未导入此订阅。',
      INVALID_CREDENTIALS: '订阅节点的认证参数格式错误。',
      UNSUPPORTED_GROUP: '订阅包含暂不支持的代理组类型，请使用 select 分组。',
      UNKNOWN_MEMBER: '订阅分组引用了不存在的节点。',
      AMBIGUOUS_MEMBER: '订阅包含重名节点或分组，无法确定引用。',
      RESERVED_MEMBER: '订阅中的节点或分组名称使用了保留名称。',
      DUPLICATE_MEMBER: '订阅分组重复引用了同一成员。',
      DUPLICATE_NODE: '订阅包含重复连接，未导入此订阅。',
      GROUP_CYCLE: '订阅分组存在循环引用，未导入此订阅。',
      INVALID_NODE_COUNT: '订阅没有可用节点，或节点数量超过上限。',
      SUBSCRIPTION_TOO_LARGE: '订阅内容超过 4 MiB 上限，未导入此订阅。',
      RESPONSE_TOO_LARGE: '订阅下载内容超过 4 MiB 上限，未导入此订阅。',
      FETCH_CANCELLED: '本次订阅更新已取消，原有节点保持不变。',
      REDIRECT_BLOCKED: '订阅跳转到了不允许的地址，请使用最终的 HTTPS 订阅地址。',
      REDIRECT_LIMIT: '订阅跳转次数过多，请使用最终的 HTTPS 订阅地址。',
      UNSUPPORTED_ENCODING: '订阅服务器返回了暂不支持的压缩格式。',
      EXIT_LIMIT: '最多同时启用 5 个节点，请先停用暂不使用的代理。',
      PORT_RESERVED: '未能分配可用代理端口，请稍后重试。',
      SOURCE_IN_USE: '此订阅仍有代理使用，请先恢复相关账号的原代理，并在高级诊断中移除出口。',
      DEFAULT_PROXY_UNAVAILABLE: '无法读取或保存 Magpie 默认代理，请核对本机连接。',
      DEFAULT_PROXY_CONFLICT: 'Magpie 默认代理已在其他位置更改，请先核对。',
      DEFAULT_PROXY_IN_USE: '此代理仍被默认设置使用，请先恢复默认代理的原设置。',
      DEFAULT_PROXY_RUNTIME_FAILED: '默认代理未能启动，请检查内核和运行状态。',
      DEFAULT_PROXY_REVIEW_REQUIRED: '默认代理配置待核对，请先点击“核对”。',
      DEFAULT_PROXY_ALREADY_SET: 'Magpie 已使用此地址，请先在原设置中调整后再接管。',
      STALE_DEFAULT_PROXY: '默认代理已变化，请刷新状态后重试。',
      DEFAULT_PROXY_NOT_APPLIED: '本次修改未生效，已保留原默认代理。可以重新选择或恢复原设置。',
    };
    return messages[error.message] ?? '未能完成操作，请刷新状态后重试。';
  }
  function showFailure(error, target) {
    const text = errorText(error); if (target) get(target).textContent = text; notice(text);
    if (page.blocked) globalThis.mpsDialogs.open('recovery-dialog');
  }
  function importSummary(source) {
    const report = source?.importReport;
    if (!report) return '订阅已更新。';
    return `已导入 ${report.imported} 个节点${report.skipped ? `，跳过 ${report.skipped} 个` : ''}${report.duplicates ? `，合并 ${report.duplicates} 个重复连接` : ''}${report.skippedGroups ? `，忽略 ${report.skippedGroups} 个分组` : ''}。`;
  }
  function importDetails(report) {
    if (!report) return;
    const details = el('details', 'import-report'), summary = el('summary', '',
      `已导入 ${report.imported} 个${report.skipped ? `，跳过 ${report.skipped} 个` : ''}${report.duplicates ? `，合并重复 ${report.duplicates} 个` : ''}${report.skippedGroups ? `，忽略分组 ${report.skippedGroups} 个` : ''} · 导入详情`);
    const reasons = {
      DUPLICATE_NODE: '连接重复，已保留首次名称', UNSUPPORTED_PROTOCOL: '协议暂不支持',
      UNSUPPORTED_URI_PROTOCOL: '分享链接协议暂不支持', UNSUPPORTED_TRANSPORT: '传输方式暂不支持',
      UNSUPPORTED_FIELD: '包含暂不支持的参数', UNSUPPORTED_GROUP: '此策略组暂不支持，节点仍可单独使用',
      UNSUPPORTED_TLS_POLICY: '要求跳过证书校验', UNKNOWN_MEMBER: '成员不存在或已跳过',
      AMBIGUOUS_MEMBER: '名称重复，无法确定引用', DUPLICATE_MEMBER: '成员重复',
      GROUP_CYCLE: '存在循环引用', INVALID_MEMBERS: '没有有效成员或成员格式错误',
      INVALID_PORT: '端口无效，须为 1 至 65535 的整数', INVALID_SERVER: '服务器地址格式错误',
      INVALID_CREDENTIALS: '认证信息不完整或格式错误', INVALID_NODE_OPTION: '节点参数不完整或格式错误',
      INVALID_NAME: '名称为空、过长或含无效字符', RESERVED_MEMBER: '名称使用了保留名称',
      INVALID_URI: '分享链接的地址、端口或编码错误', INVALID_DOCUMENT: '节点数据结构无效',
    };
    details.append(summary, el('p', '', `原始 ${report.total} 条，导入 ${report.imported} 个，跳过 ${report.skipped} 个，合并重复 ${report.duplicates} 个。`));
    const list = el('ul');
    for (const item of report.issues) {
      const location = item.kind === 'node' ? `第 ${item.index + 1} 条节点`
        : `第 ${item.index + 1} 个分组${item.member === undefined ? '' : `的第 ${item.member + 1} 个成员`}`;
      list.append(el('li', '', `${location}，${reasons[item.code] ?? '参数格式不符合要求'}。`));
    }
    details.append(list);
    if (report.issueCount > report.issues.length) details.append(el('p', '', `共有 ${report.issueCount} 项提示，仅展示前 ${report.issues.length} 项。`));
    return details;
  }
  function switchTab(name, focus = false) {
    for (const tab of ['proxies', 'accounts']) {
      const active = name === tab;
      get(`tab-${tab}`).setAttribute('aria-selected', String(active)); get(`tab-${tab}`).tabIndex = active ? 0 : -1;
      get(`panel-${tab}`).hidden = !active;
    }
    if (focus) get(`tab-${name}`).focus();
    if (name === 'accounts' && page.accounts && !rows.length) loadAccounts();
  }
  for (const name of ['proxies', 'accounts']) {
    get(`tab-${name}`).addEventListener('click', () => switchTab(name));
    get(`tab-${name}`).addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault(); switchTab(event.key === 'Home' ? 'proxies' : event.key === 'End' ? 'accounts' : name === 'proxies' ? 'accounts' : 'proxies', true);
    });
  }
  function actionButton(text, handler, className = '') {
    const button = el('button', className, text); button.type = 'button'; button.disabled = busy(); button.addEventListener('click', handler); return button;
  }
  function coreReady() { return Boolean(view?.backend?.core?.active.artifact); }
  function matchingExit(node) { return view?.exits.find(exit => exit.source === node.source && exit.revision === node.revision && exit.node === node.id && !exit.needsReview); }
  function running(exit) { return exit && view?.runtime.some(item => item.exit === exit.id && item.generation === exit.generation && item.state === 'running' && item.ingress === 'forwarding'); }
  function measurement(node, exit) {
    const id = exit ? `exit/${exit.id}/${exit.generation}` :
      `node/${nodeKey(node)}${groupFilter === '' ? '' : `/group/${groupFilter}`}`;
    return view?.backend?.tests?.find(result => result.id === id);
  }
  function testLabel(result) {
    if (!result) return '未测试';
    const expired = Date.now() - result.checkedAt > 10 * 60000;
    return `${expired ? '上次 ' : ''}${result.status === 'passed' ? `${result.latencyMs} ms` : errorText({message:result.error})}`;
  }
  function testClasses(result, testing = false) {
    if (testing) return ' testing';
    if (!result) return '';
    if (result.status !== 'passed') return ' failed';
    // Follow Clash Verge 2.6.0's display thresholds while keeping Magpie's palette.
    return ` passed ${result.latencyMs >= 400 ? 'latency-slow' : result.latencyMs >= 250 ? 'latency-medium' : 'latency-fast'}`;
  }
  function testStatus(result, exit = false, testing = false) {
    const label = el('span', `test-result${testClasses(result, testing)}`, testing ? '测试中…' : testLabel(result));
    label.setAttribute('aria-busy', String(testing));
    label.title = testing ? '正在验证账号代理的 HTTPS 连接' : result ? `${result.status === 'passed' ? exit ? '账号代理 HTTPS 连接测试通过' : '节点统一延迟测试通过' : '本次连接测试未通过'} · ${new Date(result.checkedAt).toLocaleString()}。${exit ? '目标为 Google HTTPS 检测站点。' : '使用分组地址或默认 Google HTTP 检测站点。'}结果仅代表测试时的连接情况。` : '尚未验证实际网络连接';
    return label;
  }
  async function runTests(nodes, exit, group = groupFilter) {
    if (!page.operates || !coreReady()) { notice('请先安装代理内核，再测试连接。'); return; }
    const source = exit ? undefined : view.sources.find(row => row.id === nodes[0]?.source);
    const scope = exit ? '账号代理' : `订阅“${source?.name ?? ''}”`;
    await task(async () => {
      const context = group === '' || group === null || exit ? {} : { group: Number(group) };
      testRun = { cancelled: false, done: 0, total: exit ? 1 : nodes.length, keys: new Set(), source: source?.id };
      let passed = 0;
      try {
        testRun.keys = new Set(exit ? [`exit/${exit.id}/${exit.generation}`] : nodes.map(node => `node/${nodeKey(node)}`));
        render();
        const selected = nodes.map(node => ({source:node.source,revision:node.revision,node:node.id}));
        const result = await page.run(exit ? 'exit.test' : 'node.batch', exit
          ? {exit:exit.id,generation:exit.generation} : {selected, ...context}, progress => {
            if (!testRun) return;
            testRun.done = progress.completed;
            passed += progress.results.filter(row => row.status === 'passed').length;
            for (const row of progress.results) testRun.keys.delete(row.id.replace(/\/group\/\d+$/, ''));
            render();
          });
        const results = result.results ?? [result];
        passed = results.filter(row => row.status === 'passed').length;
        testRun.done = results.length; testRun.cancelled ||= result.cancelled === true;
        testRun.keys.clear(); render();
        notice(`${testRun.cancelled ? '已停止后续测速。' : `${scope}连接测试完成。`}已测 ${testRun.done} 项，通过 ${passed} 项${testRun.done > passed ? `，未通过 ${testRun.done - passed} 项` : ''}。`);
      } finally { testRun = undefined; }
    });
  }
  function stopExit(exit) {
    confirm('停用代理', `停用“${exit.name}”会关闭相关连接，已分配账号的配置保持不变。`, async () => {
      await page.run('exit.disable',{exit:exit.id,generation:exit.generation,confirm:true}); notice('代理已停用。');
    });
  }
  const changeLabels = {
    renamed: '节点已改名', changed: '同名节点的连接参数已变化', removed: '原节点已从订阅移除',
    ambiguous: '存在多个同名节点', pending: '订阅地址已变化，等待更新',
  };
  function openSnapshot(exit) {
    updatingSnapshot = { ...exit };
    const change = exit.subscriptionChange;
    get('snapshot-description').textContent = `${exit.name} · 当前保留 ${exit.nodeName}。${changeLabels[change?.kind] ?? '选择最新订阅中的节点'}。`;
    const nodes = (view?.nodes ?? []).filter(node => node.source === exit.source);
    const select = get('snapshot-node');
    select.replaceChildren(new Option('请选择节点', ''), ...nodes.map(node =>
      new Option(`${node.name} · ${node.protocol.toUpperCase()}`, node.id)));
    select.value = change?.candidate?.node ?? '';
    get('snapshot-status').textContent = '';
    get('snapshot-confirm').checked = false;
    get('save-snapshot').disabled = true;
    globalThis.mpsDialogs.open('snapshot-dialog'); select.focus();
  }
  function changeDetails(source) {
    const changed = (view?.exits ?? []).filter(exit => exit.source === source.id && exit.subscriptionChange);
    if (!changed.length) return;
    const details = el('details', 'subscription-changes'), summary = el('summary', '', `${changed.length} 个已保存代理有订阅变化`);
    details.append(summary);
    for (const exit of changed) {
      const change = exit.subscriptionChange, item = el('div', 'subscription-change-row'), info = el('div');
      info.append(el('strong', '', exit.name), el('p', '', changeLabels[change.kind]));
      const affected = [
        ...(change.accounts ? [`${change.accounts} 个账号绑定`] : []),
        ...(change.defaultProxy ? ['默认代理'] : []),
      ];
      info.append(el('small', 'muted', affected.length ? `涉及${affected.join('、')}，当前配置保持不变。` : '当前保存的节点保持不变。'));
      const update = actionButton('查看并更新', () => openSnapshot(exit), 'quiet');
      update.disabled ||= !page.operates || !change.revision;
      item.append(info, update); details.append(item);
    }
    return details;
  }
  const snapshotReady = () => {
    get('save-snapshot').disabled = busy() || !page.operates || !get('snapshot-node').value || !get('snapshot-confirm').checked;
  };
  get('snapshot-node').addEventListener('change', () => { get('snapshot-confirm').checked = false; snapshotReady(); });
  get('snapshot-confirm').addEventListener('change', snapshotReady);
  get('save-snapshot').addEventListener('click', () => task(async () => {
    if (!updatingSnapshot || !get('snapshot-confirm').checked) return;
    const before = updatingSnapshot;
    try {
      const exit = view?.exits.find(row => row.id === before.id);
      if (!exit || exit.generation !== before.generation) throw new Error('STALE_EXIT');
      // A refresh while this dialog is open requires a fresh review.
      const revision = before.subscriptionChange?.revision;
      const node = view.nodes.find(row => row.source === before.source &&
        row.revision === revision && row.id === get('snapshot-node').value);
      if (!node) throw new Error('STALE_CATALOG');
      const selected = { source: node.source, revision: node.revision, node: node.id };
      if (exit.enabled && !running(exit)) await page.run('exit.enable', { exit: exit.id, generation: exit.generation, confirm: true });
      await page.run(exit.enabled ? 'exit.switch' : 'exit.replace', {
        exit: exit.id, generation: exit.generation, selected, confirm: true,
      });
      updatingSnapshot = undefined; get('snapshot-dialog').close();
      notice('代理节点已更新，原端口、账号绑定和默认代理设置保持不变。');
    } catch (error) {
      if (['STALE_EXIT', 'STALE_CATALOG'].includes(error.message) && !page.blocked) {
        await page.refresh();
        const latest = view?.exits.find(row => row.id === before.id);
        if (latest?.subscriptionChange) {
          openSnapshot(latest);
          get('snapshot-status').textContent = '订阅或代理已变化，请重新选择并确认。';
        } else {
          updatingSnapshot = undefined; get('snapshot-dialog').close();
          notice('代理状态已变化，请查看最新配置。');
        }
        return;
      }
      throw error;
    }
  }, 'snapshot-status'));
  function renderRunning() {
    const exits = view?.exits.filter(exit => exit.enabled || running(exit)) ?? [];
    get('running-section').hidden = !exits.length;
    get('running-count').textContent = `${exits.length} 项`;
    get('running-list').replaceChildren(...exits.map(exit => {
      const row=el('div','running-row'), info=el('div','running-info'), active=running(exit);
      const dot=el('span',`state-dot${active?' ready':''}`); dot.setAttribute('aria-hidden','true');
      info.append(dot,el('strong','',exit.name),el('span','muted',active?'运行中':'运行状态待核对'));
      const actions=el('div','source-actions');
      const defaults=view?.backend?.defaultProxy, isDefault=[defaults?.exit,defaults?.pendingExit].includes(exit.id);
      const stop=actionButton(isDefault?'默认代理':'停用',()=>stopExit(exit),'quiet');
      if(isDefault){stop.disabled=true;stop.title='请在下方默认代理区恢复原设置后再停用';}
      actions.append(stop);row.append(info,actions);return row;
    }));
  }
  function renderProxies() {
    const previousList = get('proxy-list').querySelector('.source-nodes');
    if (previousList && displayedSource) scrollPositions.set(displayedSource, previousList.scrollTop);
    const query = get('proxy-search').value.toLocaleLowerCase().trim();
    const sources = view?.sources ?? [], nodes = view?.nodes ?? [];
    const nodesFor = source => nodes.filter(node => node.source === source.id &&
      (!query || source.name.toLocaleLowerCase().includes(query) || node.name.toLocaleLowerCase().includes(query)));
    const visible = sources.filter(source => !query || source.name.toLocaleLowerCase().includes(query) || nodesFor(source).length);
    get('proxy-count').textContent = String(sources.length);
    if (!sources.some(source=>source.id===selectedSource)) selectedSource=sources[0]?.id;
    const current=visible.find(source=>source.id===selectedSource)??visible[0];
    const descriptions = {ready:'已更新',empty:'等待更新',failed:'更新失败',error:'更新失败'};
    get('subscription-list').replaceChildren(...visible.map(source=>{
      const choice=actionButton('',()=>{
        selectedSource=source.id;notice('');renderProxies();get(`subscription-${source.id}`).focus();
      },'subscription-choice');
      choice.id=`subscription-${source.id}`;
      if (testRun?.source) choice.disabled = false;
      choice.setAttribute('aria-pressed',String(source.id===current?.id));
      choice.append(el('strong','',source.name),el('small','',`${nodesFor(source).length} 个节点`));
      return choice;
    }));
    if(!visible.length)get('subscription-list').append(el('p','muted',sources.length?'无匹配订阅':'尚未添加'));
    if (!current) {
      const empty = el('div','empty-state');
      empty.append(el('span','empty-symbol','⇄'),el('h3','',sources.length?'没有匹配的节点':'从一条订阅开始'),el('p','',sources.length?'换个关键词，或选择其他订阅。':'添加订阅后，在这里选择节点并分配给账号。'));
      get('proxy-list').replaceChildren(empty);renderRunning();return;
    }
    const card=el('article','source-card'),heading=el('div','source-heading'),info=el('div','source-info');
    let sourceNodes=nodesFor(current);
    if (displayedSource && displayedSource !== current.id) groupFilter='';
    displayedSource=current.id;
    const groups=(view?.groups??[]).filter(group=>group.source===current.id&&group.revision===current.revision);
    if(groupFilter&&!groups.some(group=>String(group.index)===groupFilter))groupFilter='';
    if(groupFilter){
      const members=new Set(),visited=new Set();
      const collect=index=>{
        if(visited.has(index))return;visited.add(index);
        for(const member of groups.find(group=>group.index===index)?.members??[]){
          if(member.node)members.add(member.node);else if(Number.isInteger(member.group))collect(member.group);
        }
      };
      collect(Number(groupFilter));sourceNodes=sourceNodes.filter(node=>members.has(node.id));
    }
    const totalNodes=nodes.filter(node=>node.source===current.id).length;
    if(testFilter==='passed')sourceNodes=sourceNodes.filter(node=>measurement(node)?.status==='passed');
    if(testFilter==='untested')sourceNodes=sourceNodes.filter(node=>!measurement(node));
    if(testSort==='latency')sourceNodes.sort((a,b)=>{
      const score=node=>{const result=measurement(node);return result?.status==='passed'?result.latencyMs:Infinity;};
      return score(a)-score(b);
    });
    if(testSort==='name')sourceNodes.sort((a,b)=>a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
    info.append(el('h3','',current.name),el('p','muted',`${descriptions[current.status]??'等待更新'}${current.succeeded?` · ${new Date(current.succeeded).toLocaleString()}`:''}`));
    const actions=el('div','source-actions');
    const testSubscription = actionButton(testRun?.source === current.id ? '测试中…' : '测试连接',
      () => runTests(nodes.filter(node => node.source === current.id), undefined, null), 'quiet');
    testSubscription.setAttribute('aria-label', '测试当前订阅连接');
    testSubscription.title = `测试“${current.name}”的全部 ${totalNodes} 个节点，不受列表筛选影响，不使用上方正在运行的代理`;
    testSubscription.disabled ||= !totalNodes || !coreReady() || !page.operates;
    actions.append(testSubscription, actionButton('更新',()=>task(async()=>{await page.run('source.refresh',{source:current.id,generation:current.generation});notice(importSummary(view.sources.find(row=>row.id===current.id)));})),
      actionButton('编辑',()=>openSource(current),'quiet'),
      actionButton('删除',()=>confirm('删除订阅',`删除“${current.name}”及其目录。仍被代理使用的订阅会保留。`,async()=>{await page.run('source.delete',{source:current.id,generation:current.generation,confirm:true});notice('订阅已删除。');}),'quiet danger'));
    heading.append(info,actions);card.append(heading);
    const changes = changeDetails(current); if (changes) card.append(changes);
    if (current.importReport) card.append(importDetails(current.importReport));
    const nodeHeader=el('div','node-header'),tools=el('div','node-tools');
    const selector=(label,options,value,change)=>{
      const select=el('select');select.setAttribute('aria-label',label);
      select.replaceChildren(...options.map(([value,text])=>new Option(text,value)));select.value=value;
      select.addEventListener('change',()=>{
        change(select.value);
        const list=get('proxy-list').querySelector('.source-nodes');if(list)list.scrollTop=0;
        scrollPositions.set(current.id,0);renderProxies();
        [...get('proxy-list').querySelectorAll('select')].find(control=>control.getAttribute('aria-label')===label)?.focus();
      });
      return select;
    };
    tools.append(selector('节点排序',[['original','订阅顺序'],['latency','延迟从低到高'],['name','按名称排序']],testSort,value=>{testSort=value;}),
      selector('测试结果筛选',[['','全部状态'],['passed','测试通过'],['untested','未测试']],testFilter,value=>{testFilter=value;}));
    if(groups.length)tools.prepend(selector('订阅分组',[['','全部分组'],...groups.map(group=>[String(group.index),group.name])],groupFilter,value=>{groupFilter=value;}));
    const batch=actionButton('测试筛选节点',()=>runTests([...sourceNodes]),'quiet');
    batch.setAttribute('aria-label','测速当前筛选节点');batch.disabled ||= !sourceNodes.length||!coreReady()||!page.operates;tools.append(batch);
    if(testRun?.source === current.id){
      const cancel=el('button','quiet',testRun.cancelled?'正在结束…':'停止测速');cancel.type='button';cancel.disabled=testRun.cancelled;
      cancel.addEventListener('click',async()=>{
        testRun.cancelled=true;renderProxies();
        try { await page.cancelTest(); }
        catch { if(testRun){testRun.cancelled=false;renderProxies();notice('停止请求尚未确认，请重试。');} }
      });
      tools.append(el('span','test-progress',`已测 ${testRun.done} / ${testRun.total}`),cancel);
    }
    nodeHeader.append(el('span','node-count',`${sourceNodes.length} / ${totalNodes} 节点`),tools);card.append(nodeHeader);
    const list=el('div','source-nodes');list.tabIndex=0;list.setAttribute('role','region');list.setAttribute('aria-label','可滚动节点列表');
    for(const node of sourceNodes){
      const row=el('div','node-row'), info=el('div','node-info'), exit=matchingExit(node), active=running(exit);
      const protocol=el('span','protocol-badge',node.protocol.toUpperCase());
      const name=el('strong','',node.name);name.title=node.name;
      info.append(name);
      if(active||exit?.enabled)info.append(el('small',active?'runtime-ready':'',active?'运行中':'待核对'));
      const result=measurement(node),testing=testRun?.keys.has(`node/${nodeKey(node)}`);
      const test=actionButton(testing?'测试中…':testLabel(result),()=>runTests([node]),`node-test${testClasses(result,testing)}`);
      test.setAttribute('aria-busy',String(Boolean(testing)));
      test.setAttribute('aria-label',`测速 ${node.name}`);test.title=testing?'正在测量节点统一延迟':`${testStatus(result).title.replace(/。$/,'')}。点击重新测速`;
      test.disabled ||= !coreReady()||!page.operates;
      row.append(protocol,info,test,actionButton('分配',()=>openAssignment(undefined,node),'assign-button'));list.append(row);
    }
    if(current.last_error)list.append(el('p','inline-empty',errorText({message:current.last_error})));
    else if(!sourceNodes.length)list.append(el('p','inline-empty',totalNodes?'没有符合筛选条件的节点。':'暂无节点，点击“更新”读取订阅。'));
    card.append(list);get('proxy-list').replaceChildren(card);list.scrollTop=scrollPositions.get(current.id)??0;renderRunning();
  }
  function proxyLabel(row) {
    const binding = row.bindingState;
    if (binding?.pending || binding?.needsReview) return '配置待核对';
    if (binding?.currentMatches === true && binding.phase !== 'restored' && binding.phase !== 'draft') return view?.exits.find(exit => exit.id === binding.exit)?.name ?? '已分配代理';
    if (row.currentKind === 'inherit' && row.inheritsDefault === false) return '供应商专用代理';
    const defaults = view?.backend?.defaultProxy;
    return row.currentKind === 'inherit' ? row.inheritsDefault && defaults?.phase === 'active'
      ? `默认代理 · ${view?.exits.find(exit=>exit.id===defaults.exit)?.name??'已配置'}`
      : '跟随 Magpie 设置' : row.currentKind === 'proxy' ? '其他代理' : '无法读取';
  }
  function renderDefaultProxy() {
    const defaults = view?.backend?.defaultProxy, select = get('default-proxy-select'), previous = select.value;
    const options = [new Option('选择代理节点', '')];
    if (view?.exits.length) {
      const group = el('optgroup'); group.label = '已保存的代理';
      for (const exit of view.exits) group.append(new Option(exit.name, `exit:${exit.id}`));
      options.push(group);
    }
    for (const source of view?.sources??[]) {
      const group = el('optgroup'); group.label = source.name;
      for (const node of view.nodes.filter(row=>row.source===source.id))
        group.append(new Option(node.name, `node:${nodeKey(node)}`));
      if (group.children.length) options.push(group);
    }
    select.replaceChildren(...options);
    select.value = previous && [...select.options].some(option=>option.value===previous) ? previous :
      defaults?.exit ? `exit:${defaults.exit}` : '';
    const exit = view?.exits.find(row=>row.id===defaults?.exit);
    const active = defaults?.phase === 'active' && !defaults.needsReview && defaults.observed;
    get('default-proxy-status').textContent = !defaults?.available ? '本机默认代理暂不可用' :
      defaults.phase === 'unset' ? '未启用' : defaults.needsReview || !defaults.observed ? '配置待核对' :
      active ? `${exit?.name??'已配置'} · ${defaults.running?'运行中':'未运行'}` :
      defaults.phase === 'conflict' ? '外部设置有变化' : '操作结果待核对';
    select.disabled = busy() || !defaults?.available || !page.operates;
    get('save-default-proxy').disabled = select.disabled || !select.value || !coreReady() ||
      defaults?.phase !== 'unset' && !active;
    get('restore-default-proxy').hidden = !active;
    get('restore-default-proxy').disabled = busy() || !page.operates;
    get('reconcile-default-proxy').hidden = !defaults || !defaults.exit && defaults.available;
    get('reconcile-default-proxy').textContent = defaults?.exit ? '核对' : '重新检测';
    get('reconcile-default-proxy').title = defaults?.exit
      ? '重新读取 Magpie 默认代理并核对保存结果，配置匹配时尝试恢复内核运行。'
      : '重新检测本机 Magpie 默认代理设置接口。';
    get('reconcile-default-proxy').disabled = busy() || !page.operates;
    get('release-default-proxy').hidden = defaults?.phase !== 'conflict';
    get('release-default-proxy').disabled = busy() || !page.operates;
  }
  get('default-proxy-select').addEventListener('change', renderDefaultProxy);
  get('save-default-proxy').addEventListener('click',()=> {
    const selected = get('default-proxy-select').value, generation = view.backend.defaultProxy.generation;
    confirm('设置默认代理', '未单独指定代理的账号将跟随此代理。继承全局设置的 Magpie 下载和更新也会使用它。', async()=> {
      let exit;
      if (selected.startsWith('exit:')) exit = view.exits.find(row=>row.id===selected.slice(5));
      else {
        const node = view.nodes.find(row=>`node:${nodeKey(row)}`===selected);
        if (!node) throw new Error('STALE_CATALOG');
        const created = await page.run('proxy.create',{selected:{source:node.source,revision:node.revision,node:node.id}});
        exit = view.exits.find(row=>row.id===created.id);
      }
      if (!exit) throw new Error('STALE_EXIT');
      await page.run('default.set',{generation,exit:exit.id,exitGeneration:exit.generation,confirm:true});
      notice('默认代理已设置。账号单独配置保持不变。');
    });
  });
  get('restore-default-proxy').addEventListener('click',()=>confirm('恢复默认代理原设置',
    '恢复启用前的 Magpie 默认代理，账号独立配置及已运行代理保持不变。', async()=> {
      await page.run('default.restore',{generation:view.backend.defaultProxy.generation,confirm:true}); notice('已恢复默认代理原设置。');
    }));
  get('reconcile-default-proxy').addEventListener('click',()=>task(async()=> {
    const defaults = view.backend.defaultProxy;
    await page.run(defaults.exit?'default.reconcile':'default.check',defaults.exit?{generation:defaults.generation}:{});
    notice(view.backend.defaultProxy.available?'已核对默认代理设置。':'当前 Magpie 未提供可用的默认代理设置接口。');
  }));
  get('release-default-proxy').addEventListener('click',()=>confirm('保留外部设置并解除',
    '保留当前 Magpie 设置并解除本插件的默认代理管理，不停用已有代理。', async()=> {
      await page.run('default.release',{generation:view.backend.defaultProxy.generation,confirm:true});notice('已解除默认代理管理，外部设置保持不变。');
    }));
  function renderAccounts() {
    get('account-gate').hidden = page.accounts;
    get('accounts-workspace').hidden = !page.accounts;
    get('connect-accounts').disabled = !page.connected || !globalThis.mpsAuthorization?.accountsAvailable || busy();
    if (!page.accounts) return;
    const filter = get('provider-filter'), previous = filter.value, providers = new Map(rows.map(row => [row.provider,row.providerName]));
    filter.replaceChildren(new Option('全部供应商',''), ...[...providers].map(([id,name]) => new Option(name,id)));
    filter.value = providers.has(previous) ? previous : '';
    const query = get('account-search').value.toLocaleLowerCase().trim();
    const shown = rows.filter(row => (!filter.value || row.provider === filter.value) && `${row.target} ${row.providerName}`.toLocaleLowerCase().includes(query));
    get('account-count').textContent = loadingAccounts ? '正在读取账号…' : `${shown.length} / ${rows.length} 个账号`;
    const list = shown.map(row => {
      const line = el('div','account-row'); line.setAttribute('role','row');
      const identity = el('div'), current = el('div','account-proxy'); identity.setAttribute('role','cell'); current.setAttribute('role','cell');
      const label=el('span','',proxyLabel(row)),binding=row.bindingState,exit=view?.exits.find(exit=>exit.id===binding?.exit);
      current.append(label);
      if(binding?.currentMatches===true&&binding.phase!=='restored'&&binding.phase!=='draft'&&!binding.pending&&!binding.needsReview){
        const status=el('div','account-connection');
        status.append(el('small',running(exit)?'runtime-ready':'',running(exit)?'运行中':'代理未运行'));
        if(running(exit)){status.append(testStatus(measurement(undefined,exit),true,testRun?.keys.has(`exit/${exit.id}/${exit.generation}`)));const test=actionButton('验证账号代理',()=>runTests([],exit),'quiet');test.disabled ||= !page.operates;status.append(test);}
        current.append(status);
      }
      identity.append(el('strong','',row.target),el('small','',`${row.providerName}${row.identityKind === 'key-id' ? ' · API Key' : ''}`));
      if(binding?.currentMatches===false)current.append(el('small','','当前配置与已保存绑定不同'));
      if (binding?.currentMatches === true && exit?.subscriptionChange && !['draft','restored'].includes(binding.phase)) {
        const changed = actionButton(changeLabels[exit.subscriptionChange.kind], () => {
          selectedSource = exit.source; get('proxy-search').value = ''; switchTab('proxies'); renderProxies();
          const details = get('proxy-list').querySelector('.subscription-changes');
          if (details) { details.open = true; details.querySelector('summary').focus(); }
        }, 'quiet subscription-change-link');
        current.append(changed);
      }
      if (!row.selectable) {
        const readonly=el('small','',row.readable?'仅查看':'状态待核对');
        readonly.title=row.reason==='ADMIN_UNSUPPORTED_DTO'
          ? '当前 Magpie 配置含尚未验证的保存格式，暂时保留查看能力。'
          : '账号身份、启用状态或配置尚未满足修改条件。请先在 Magpie 中检查。';
        current.append(readonly);
      }
      const needsReview = row.bindingState?.pending || row.bindingState?.needsReview;
      const change = actionButton(needsReview ? '核对' : '更改', () => needsReview ? reconcile(row) : openAssignment(row),'quiet');
      if(needsReview)change.title='重新读取此账号代理，确认上次保存结果，不会重复保存。';
      const action=el('div');action.setAttribute('role','cell');action.append(change);
      change.disabled ||= !row.selectable; line.append(identity,current,action); return line;
    });
    if (!list.length) {const empty=el('div','empty-state');empty.append(el('p','',loadingAccounts ? '正在读取 Magpie 账号…' : rows.length ? '没有匹配的账号。' : '暂无账号，请先在 Magpie 中添加。'));list.push(empty);}
    get('account-list').replaceChildren(...list);
  }
  function render() {
    clearTimeout(expiryTimer);
    if (page.snapshot) view = page.snapshot;
    if (!page.connected) { view = undefined; rows = []; }
    const expirations=(view?.backend?.tests??[]).map(result=>result.checkedAt+10*60000-Date.now()).filter(delay=>delay>0);
    if(expirations.length)expiryTimer=setTimeout(render,Math.min(...expirations)+25);
    const core = view?.backend?.core;
    get('core-state').textContent = core?.active.artifact ? `已安装 · Mihomo ${core.version}` : core ? '尚未安装代理内核' : page.connected ? '已连接' : '正在连接';
    get('core-dot').classList.toggle('ready', Boolean(core?.active.artifact));
    get('open-core').textContent = core?.active.artifact ? '内核详情' : '安装内核';
    get('download-core').hidden = coreReady();
    get('download-core').disabled = !page.operates || !view?.backend || busy();
    get('core-download-info').textContent = coreReady() ? '当前内核已就绪。' :
      core ? `从 GitHub 下载 Mihomo ${core.version}，约 ${(core.archive.size/1024/1024).toFixed(1)} MB。` : '';
    get('add-proxy').disabled = !page.manages || !view || busy();
    get('save-source').disabled = !page.manages || busy(); get('install-core').disabled = !page.operates || !view?.backend || busy();
    get('reload-accounts').disabled = busy();
    get('open-settings').disabled = busy();
    snapshotReady();
    renderProxies(); renderDefaultProxy(); renderAccounts(); updateAssignment();
    if (page.accounts && page.snapshot?.accountsAvailable && !page.busy && !page.blocked && !hadAccountAccess) {
      hadAccountAccess = true;
      if (get('permission-dialog').open) get('permission-dialog').close();
      queueMicrotask(() => loadAccounts());
    } else if (!page.accounts) { hadAccountAccess = false; rows = []; }
  }
  async function task(work, target) {
    if (busy()) return;
    flowBusy = true; notice(''); render();
    try { return await work(); }
    catch (error) { showFailure(error,target); }
    finally { flowBusy=false;render(); }
  }
  async function loadAccounts() {
    if (!page.accounts || loadingAccounts || flowBusy || page.busy || page.blocked) return;
    loadingAccounts=true;renderAccounts();
    try { const result=await page.run('account.list',{}); rows=result.accounts; }
    catch (error) { showFailure(error); }
    finally {
      loadingAccounts=false;render();fillAssignment();
      if (pendingNode && rows.some(row=>row.selectable)) {
        const node=pendingNode;pendingNode=undefined;
        fillAssignment(undefined,node);globalThis.mpsDialogs.open('assignment-dialog');
      }
    }
  }
  get('reload-accounts').addEventListener('click', loadAccounts);
  get('proxy-search').addEventListener('input', renderProxies); get('account-search').addEventListener('input',renderAccounts);get('provider-filter').addEventListener('change',renderAccounts);
  function openSource(source) {
    editingSource=source;get('source-form-status').textContent='';
    get('source-dialog-title').textContent=source?'编辑订阅':'添加订阅';
    get('source-url-label').textContent=source?'替换订阅地址，可留空保留原地址':'订阅地址';
    get('new-source-url').value='';get('new-source-url').required=!source;
    get('new-source-name').value=source?.autoName?'':source?.name??'';
    get('save-source').textContent=source?'保存修改':'添加并更新';
    globalThis.mpsDialogs.open('source-dialog');get(source?'new-source-name':'new-source-url').focus();
  }
  get('add-proxy').addEventListener('click',()=>openSource());
  get('source-form').addEventListener('submit', event => {
    event.preventDefault();
    const raw=get('new-source-url').value, name=get('new-source-name').value.trim(), editing=editingSource;
    let url;
    if(raw||!editing){
      try {url=new URL(raw);}catch {get('source-form-status').textContent='请输入有效的 HTTPS 订阅地址。';return;}
      if (url.protocol!=='https:' || url.username || url.password) {get('source-form-status').textContent='请输入有效的 HTTPS 订阅地址。';return;}
    }
    task(async()=>{
      get('new-source-url').value='';
      if(editing){
        get('source-form-status').textContent='正在保存…';
        await page.run(raw?'source.update':'source.rename',{source:editing.id,generation:editing.generation,name,...(raw?{url:raw}:{})});
        get('source-dialog').close();notice(raw?'订阅已保存，点击“更新”读取新地址的节点。':'订阅已保存。');return;
      }
      get('source-form-status').textContent='正在添加并更新…';
      const created=await page.run('source.add',{name,url:raw});
      selectedSource=created.id;
      try {await page.run('source.refresh',{source:created.id,generation:view.sources.find(row=>row.id===created.id).generation});}
      catch(error) {get('source-dialog').close();notice(`订阅已添加，${errorText(error)}`);return;}
      get('new-source-name').value='';get('source-dialog').close();notice(`${importSummary(view.sources.find(row=>row.id===created.id))}选择节点即可分配账号。`);
    },'source-form-status');
  });
  function confirm(title, description, work) {confirmAction=work;get('confirm-title').textContent=title;get('confirm-description').textContent=description;globalThis.mpsDialogs.open('confirm-dialog');}
  get('confirm-action').addEventListener('click',()=>task(async()=>{const work=confirmAction;confirmAction=undefined;get('confirm-dialog').close();await work?.();}));
  function fillAssignment(selectedAccount, selectedNode) {
    const accounts=get('assign-account'), proxies=get('assign-proxy'), oldAccount=selectedAccount?accountKey(selectedAccount):accounts.value, oldProxy=selectedNode?`node:${nodeKey(selectedNode)}`:proxies.value;
    accounts.replaceChildren(new Option('选择账号',''),...rows.filter(row=>row.selectable).map(row=>new Option(`${row.target} · ${row.providerName}`,accountKey(row))));
    accounts.value=[...accounts.options].some(option=>option.value===oldAccount)?oldAccount:'';
    const options=[new Option('选择代理节点','')];
    const selected=rows.find(row=>accountKey(row)===accounts.value);
    if(selected?.bindingState)options.push(new Option('恢复原代理','restore'));
    for(const source of view?.sources??[]){const group=el('optgroup');group.label=source.name;for(const node of view.nodes.filter(row=>row.source===source.id))group.append(new Option(node.name,`node:${nodeKey(node)}`));options.push(group);}
    const detached=view?.exits.filter(exit=>!view.nodes.some(node=>node.source===exit.source&&node.revision===exit.revision&&node.id===exit.node))??[];
    for(const exit of detached)options.push(new Option(`${exit.name} · 已保存的代理`,`exit:${exit.id}`));
    proxies.replaceChildren(...options);proxies.value=[...proxies.options].some(option=>option.value===oldProxy)?oldProxy:'';
    if(!oldProxy&&selected?.bindingState){const exit=view?.exits.find(row=>row.id===selected.bindingState.exit);if(exit){const key=`node:${exit.source}/${exit.revision}/${exit.node}`;proxies.value=[...proxies.options].some(option=>option.value===key)?key:`exit:${exit.id}`;}}
    updateAssignment();
  }
  async function openAssignment(account, node) {
    notice(''); pendingNode=node;
    if(!page.accounts){switchTab('accounts');globalThis.mpsDialogs.open('permission-dialog');return;}
    if(!rows.length)await loadAccounts();
    get('assignment-status').textContent='';fillAssignment(account,node);globalThis.mpsDialogs.open('assignment-dialog');
  }
  function updateAssignment() {
    const account=rows.find(row=>accountKey(row)===get('assign-account').value), value=get('assign-proxy').value;
    get('assign-account').disabled=busy();get('assign-proxy').disabled=busy();
    const needsCore=Boolean(value&&value!=='restore'&&!coreReady());
    get('assign-import-core').hidden=!needsCore;get('assign-import-core').disabled=busy();
    get('save-assignment').disabled=busy()||!account||!value||!page.accounts||needsCore;
    get('assignment-summary').textContent=needsCore?'首次使用需安装代理内核，完成后会返回这里。':value==='restore'?'保存后恢复这个账号原来的代理设置。':'保存会启用所选代理，并修改这个账号的代理设置。';
  }
  get('assign-account').addEventListener('change',()=>fillAssignment());get('assign-proxy').addEventListener('change',updateAssignment);
  get('save-assignment').addEventListener('click',()=>task(async()=>{
    const account=rows.find(row=>accountKey(row)===get('assign-account').value), value=get('assign-proxy').value;
    if(!account||!value)throw new Error('OPERATION_UNAVAILABLE');
    get('assignment-status').textContent='正在保存…';page.selectAccount(account.provider,account.target);
    const observed=await page.run('account.observe',{provider:account.provider,target:account.target});let binding=observed.bindingState;
    if(binding?.pending||binding?.needsReview)throw new Error('ACCOUNT_NEEDS_REVIEW');
    if(value==='restore'){
      if(!binding)throw new Error('OPERATION_UNAVAILABLE');
      const preview=await page.run('binding.previewRestore',{binding:binding.binding,generation:binding.generation});
      const restored=await page.run('binding.apply',{preview:preview.preview,confirm:true});
      await page.run('binding.release',{binding:restored.binding,generation:restored.generation,confirm:true});
      notice(`已恢复 ${account.target} 原来的代理设置。`);
    }else{
      let exit;
      if(value.startsWith('node:')){
        const node=view.nodes.find(row=>`node:${nodeKey(row)}`===value);if(!node)throw new Error('STALE_CATALOG');
        exit=matchingExit(node);
        if(!running(exit)&&!coreReady())throw new Error('CORE_REQUIRED');
        if(!exit){const created=await page.run('proxy.create',{selected:{source:node.source,revision:node.revision,node:node.id}});exit=view.exits.find(row=>row.id===created.id);}
      }else exit=view.exits.find(row=>`exit:${row.id}`===value);
      if(!exit)throw new Error('STALE_EXIT');
      if(!running(exit)){if(!coreReady())throw new Error('CORE_REQUIRED');await page.run('exit.enable',{exit:exit.id,generation:exit.generation,confirm:true});exit=view.exits.find(row=>row.id===exit.id);}
      if(!binding)binding=await page.run('binding.create',{provider:account.provider,target:account.target,reviewedScope:observed.scope,exit:exit.id,exitGeneration:exit.generation});
      const preview=await page.run('binding.previewChange',{binding:binding.binding,generation:binding.generation,exit:exit.id,exitGeneration:exit.generation});
      await page.run('binding.apply',{preview:preview.preview,confirm:true});notice(`已为 ${account.target} 设置代理“${exit.name}”。`);
    }
    get('assignment-dialog').close(); rows=[];
  },'assignment-status').then(()=>{pendingNode=undefined;loadAccounts();}));
  async function reconcile(account){task(async()=>{const binding=account.bindingState;await page.run('binding.reconcile',{binding:binding.binding,generation:binding.generation});rows=[];notice('已核对当前账号配置。');}).then(loadAccounts);}
  get('core-dialog').addEventListener('cancel',()=>{returnToAssignment=false;});
  for(const button of get('core-dialog').querySelectorAll('[data-close-dialog]'))button.addEventListener('click',()=>{returnToAssignment=false;});
  get('assign-import-core').addEventListener('click',()=>{returnToAssignment=true;});
  async function finishCoreInstall(imported) {
    await page.run('core.activate',{artifact:imported.id,generation:view.backend.core.active.generation,confirm:true});
    get('core-install-status').textContent='内核已就绪。';get('core-dialog').close();notice('代理内核已就绪。');if(returnToAssignment){returnToAssignment=false;globalThis.mpsDialogs.open('assignment-dialog');}
  }
  get('download-core').addEventListener('click',()=>task(async()=>{
    get('core-install-status').textContent='正在从 GitHub 下载并校验，请稍候…';
    notice('正在下载并安装代理内核，请稍候。');
    await finishCoreInstall(await page.run('core.download',{confirm:true}));
  },'core-install-status'));
  get('install-core').addEventListener('click',()=>task(async()=>{
    get('core-install-status').textContent='正在校验并导入…';const data=await page.importCore();const imported=await page.run('core.import',data);
    await finishCoreInstall(imported);
  },'core-install-status'));
  globalThis.mpsAuthorization?.onStatus(text=>{if(get('permission-dialog').open&&text)get('account-auth-status').textContent=text;if(!page.connected&&text)notice(text);});
  globalThis.mpsAuthorization?.onAccountsChange(renderAccounts);
  page.onChange(render);
})();
