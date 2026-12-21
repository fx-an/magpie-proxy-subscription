// Normal product workflow. Fixed commands and durable receipts stay in app.js.
(() => {
  const get = id => document.getElementById(id), page = globalThis.mpsPage;
  const openedSources = new Set();
  let view, rows = [], loadingAccounts = false, flowBusy = false, hadAccountAccess = false, pendingNode, confirmAction, returnToAssignment=false;
  const nodeKey = row => `${row.source}/${row.revision}/${row.id}`;
  const accountKey = row => JSON.stringify([row.provider, row.target]);
  const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  const busy = () => flowBusy || loadingAccounts || page.busy || page.blocked;
  function notice(text) { get('dashboard-notice').textContent = text; get('dashboard-notice').hidden = !text; }
  function errorText(error) {
    const messages = {
      OPERATION_UNKNOWN: '操作结果尚未确认，请先核对，暂不重复提交。', OPERATION_PENDING: '正在处理其他操作，请稍候。',
      OPERATION_UNAVAILABLE: '当前操作不可用，请确认页面已连接且相关功能已开启。',
      ACCOUNT_NEEDS_REVIEW: '这个账号有待核对的配置，请先点击“核对”或在高级诊断中处理。',
      CORE_REQUIRED: '请先导入并使用代理内核。', STALE_CATALOG: '节点已更新，请重新选择。', STALE_EXIT: '代理配置已变化，请刷新后重新选择。',
      ADMIN_READBACK_CONFLICT: '账号配置发生变化，已停止保存，请刷新后核对。', ADMIN_UNSUPPORTED_DTO: '此账号配置暂不支持安全修改。',
      ADMIN_IDENTITY_UNKNOWN: '此账号当前不可配置，请核对 Magpie 中的账号状态。', ADMIN_IDENTITY_AMBIGUOUS: '账号标识重复，暂不能安全修改。',
      ADMIN_UNAUTHORIZED: '账号授权已失效，请在设置中重新连接。', RUNTIME_OWNER_UNAVAILABLE: '代理运行状态需要核对，请打开高级诊断。',
      FETCH_FAILED: '订阅更新失败，请检查订阅地址和网络。', DESTINATION_BLOCKED: '此订阅地址不可访问，请使用可公开访问的 HTTPS 订阅。',
      EXIT_LIMIT: '最多同时启用 5 个节点，请先停用暂不使用的代理。',
      PORT_RESERVED: '未能分配可用代理端口，请稍后重试。',
    };
    return messages[error.message] ?? '未能完成操作，请刷新状态后重试。';
  }
  function showFailure(error, target) {
    const text = errorText(error); if (target) get(target).textContent = text; notice(text);
    if (page.blocked) globalThis.mpsDialogs.open('recovery-dialog');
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
  function renderProxies() {
    const query = get('proxy-search').value.toLocaleLowerCase().trim();
    const sources = view?.sources ?? [], nodes = view?.nodes ?? [];
    get('proxy-count').textContent = `${sources.length} 项代理 · ${nodes.length} 个节点`;
    const cards = [];
    for (const source of sources) {
      const sourceMatches = source.name.toLocaleLowerCase().includes(query);
      const sourceNodes = nodes.filter(node => node.source === source.id && (sourceMatches || node.name.toLocaleLowerCase().includes(query)));
      if (query && !sourceMatches && !sourceNodes.length) continue;
      const card = el('article', 'source-card'), heading = el('div', 'source-heading'), name = el('button', 'source-name'); name.type = 'button';
      const expanded = openedSources.has(source.id) || Boolean(query); name.setAttribute('aria-expanded', String(expanded));
      name.append(el('strong', '', `${expanded ? '⌄' : '›'}  ${source.name}`));
      const descriptions = {ready:'已更新',empty:'等待更新',failed:'更新失败',error:'更新失败'};
      name.append(el('small', '', `${sourceNodes.length} 个节点 · ${descriptions[source.status] ?? '等待更新'}${source.succeeded ? ` · ${new Date(source.succeeded).toLocaleString()}` : ''}`));
      name.addEventListener('click', () => { if (openedSources.has(source.id)) openedSources.delete(source.id); else openedSources.add(source.id); renderProxies(); });
      const actions = el('div', 'source-actions');
      actions.append(actionButton('更新', () => task(async () => { await page.run('source.refresh', {source:source.id,generation:source.generation}); notice('订阅已更新。'); })));
      actions.append(actionButton('删除', () => confirm('删除订阅', `删除“${source.name}”及其目录。仍被代理使用的订阅会保留。`, async () => { await page.run('source.delete', {source:source.id,generation:source.generation,confirm:true}); notice('订阅已删除。'); })));
      heading.append(name, actions); card.append(heading);
      if (expanded) {
        const list = el('div', 'source-nodes');
        for (const node of sourceNodes) {
          const row = el('div', 'node-row'), info = el('div', 'node-info'), exit = matchingExit(node), active = running(exit);
          info.append(el('span','',node.name),el('small','',`${node.protocol.toUpperCase()}${active ? ' · 运行中' : exit?.enabled ? ' · 运行状态待核对' : ''}`));
          const buttons = el('div','actions');
          if (active) buttons.append(actionButton('停用', () => confirm('停用代理', `停用“${node.name}”会关闭相关连接，已分配账号的配置保持不变。`, async () => { await page.run('exit.disable',{exit:exit.id,generation:exit.generation,confirm:true}); notice('代理已停用。'); })));
          buttons.append(actionButton('分配', () => openAssignment(undefined,node), 'primary'));
          row.append(info, buttons); list.append(row);
        }
        if (!sourceNodes.length) list.append(el('p','muted',source.last_error ? '更新未完成，请检查地址后重试。' : '暂无节点，点击“更新”读取订阅。'));
        card.append(list);
      }
      cards.push(card);
    }
    if (!cards.length) {
      const empty = el('div','empty-state'); empty.append(el('h2','',sources.length ? '没有匹配的代理' : '添加你的第一个代理'),el('p','',sources.length ? '换个关键词试试。' : '添加订阅后，展开节点即可分配给账号。'));
      if (!sources.length) empty.append(actionButton('＋ 添加代理', openSource, 'primary'));
      cards.push(empty);
    }
    get('proxy-list').replaceChildren(...cards);
  }
  function proxyLabel(row) {
    const binding = row.bindingState;
    if (binding?.pending || binding?.needsReview) return '配置待核对';
    if (binding && binding.phase !== 'restored' && binding.phase !== 'draft') return view?.exits.find(exit => exit.id === binding.exit)?.name ?? '已分配代理';
    return row.currentKind === 'inherit' ? '跟随 Magpie 设置' : row.currentKind === 'proxy' ? '其他代理' : '无法读取';
  }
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
      const identity = el('div'), current = el('div','',proxyLabel(row)); identity.setAttribute('role','cell'); current.setAttribute('role','cell');
      identity.append(el('strong','',row.target),el('small','',`${row.providerName}${row.identityKind === 'key-id' ? ' · API Key' : ''}`));
      if (!row.selectable) current.append(el('small','','此账号状态暂不支持安全修改'));
      const needsReview = row.bindingState?.pending || row.bindingState?.needsReview;
      const change = actionButton(needsReview ? '核对' : '更改', () => needsReview ? reconcile(row) : openAssignment(row));
      change.disabled ||= !row.selectable; line.append(identity,current,change); return line;
    });
    if (!list.length) {const empty=el('div','empty-state');empty.append(el('p','',loadingAccounts ? '正在读取 Magpie 账号…' : rows.length ? '没有匹配的账号。' : '暂无账号，请先在 Magpie 中添加。'));list.push(empty);}
    get('account-list').replaceChildren(...list);
  }
  function render() {
    if (page.snapshot) view = page.snapshot;
    if (!page.connected) { view = undefined; rows = []; }
    const core = view?.backend?.core;
    get('core-state').textContent = core?.active.artifact ? `已安装 · Mihomo ${core.version}` : core ? '尚未导入代理内核' : page.connected ? '已连接' : '正在连接';
    get('core-dot').classList.toggle('ready', Boolean(core?.active.artifact));
    get('open-core').textContent = core?.active.artifact ? '内核详情' : '导入内核';
    get('add-proxy').disabled = !page.manages || !view || busy();
    get('save-source').disabled = !page.manages || busy(); get('install-core').disabled = !page.operates || !view?.backend || busy();
    get('reload-accounts').disabled = busy();
    get('open-settings').disabled = busy();
    renderProxies(); renderAccounts(); updateAssignment();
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
  function openSource() {get('source-form-status').textContent='';globalThis.mpsDialogs.open('source-dialog');get('new-source-url').focus();}
  get('add-proxy').addEventListener('click',openSource);
  get('source-form').addEventListener('submit', event => {
    event.preventDefault();
    const raw=get('new-source-url').value, name=get('new-source-name').value.trim();
    let url;try {url=new URL(raw);}catch {get('source-form-status').textContent='请输入有效的 HTTPS 订阅地址。';return;}
    if (url.protocol!=='https:' || url.username || url.password) {get('source-form-status').textContent='请输入有效的 HTTPS 订阅地址。';return;}
    task(async()=>{
      get('new-source-url').value=''; get('source-form-status').textContent='正在添加并更新…';
      const created=await page.run('source.add',{name:name||url.hostname,url:raw});
      openedSources.add(created.id);
      try {await page.run('source.refresh',{source:created.id,generation:view.sources.find(row=>row.id===created.id).generation});}
      catch(error) {get('source-dialog').close();notice(`订阅已添加，${errorText(error)}`);return;}
      get('new-source-name').value='';get('source-dialog').close();notice('代理已添加。展开节点即可分配账号。');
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
    get('assignment-summary').textContent=needsCore?'首次使用需导入一次代理内核，完成后会返回这里。':value==='restore'?'保存后恢复这个账号原来的代理设置。':'保存会启用所选代理，并修改这个账号的代理设置。';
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
  get('install-core').addEventListener('click',()=>task(async()=>{
    get('core-install-status').textContent='正在校验并导入…';const data=await page.importCore();const imported=await page.run('core.import',data);
    await page.run('core.activate',{artifact:imported.id,generation:view.backend.core.active.generation,confirm:true});
    get('core-install-status').textContent='内核已就绪。';get('core-dialog').close();notice('代理内核已就绪。');if(returnToAssignment){returnToAssignment=false;globalThis.mpsDialogs.open('assignment-dialog');}
  },'core-install-status'));
  globalThis.mpsAuthorization?.onStatus(text=>{if(get('permission-dialog').open&&text)get('account-auth-status').textContent=text;if(!page.connected&&text)notice(text);});
  globalThis.mpsAuthorization?.onAccountsChange(renderAccounts);
  page.onChange(render);
})();
