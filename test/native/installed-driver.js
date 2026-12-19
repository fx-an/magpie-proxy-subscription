// Appended only to an isolated copy of the service page. Real product handlers,
// stock installed native parent/SDK and business responses remain unchanged.
(async () => {
  const fixture = '__MPS_FIXTURE__';
  const checks = [];
  let stage = 'pair';
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const element = id => document.getElementById(id);
  const wait = async predicate => {
    for (let i = 0; i < 1200; i++) { if (predicate()) return; await pause(50); }
    throw new Error('native expectation timed out');
  };
  const select = (id, label) => {
    const option = [...element(id).options].find(row => row.textContent === label);
    if (!option) throw new Error('missing native selection');
    element(id).value = option.value;
  };
  const click = async id => {
    element(id).click();
    await wait(() => element('status').textContent === '操作已完成。');
  };
  const report = async data => fetch(`__mps/result?fixture=${fixture}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  try {
    if (location.protocol !== 'http:' || location.hostname !== '127.0.0.1' || parent === window)
      throw new Error('not installed native iframe');
    const issue = await fetch(`__mps/code?fixture=${fixture}`);
    const pairing = await issue.json();
    element('code').value = pairing.code;
    element('connect').click();
    await wait(() => element('status').textContent.includes('配对成功'));
    if (element('runtime-management').hidden) throw new Error('missing operating permission');
    checks.push('installed native SDK navigates to product service and real pairing opens isolated profile');
    stage = 'source.add';
    element('source-name').value = 'Native test source';
    element('source-url').value = 'https://127.0.0.1/?token=native-url-canary';
    await click('source-add');
    if (element('source-url').value !== '') throw new Error('URL input not cleared');
    stage = 'source.import';
    select('source-select', 'Native test source');
    element('source-input').value = JSON.stringify({ proxies: [{ name: 'Native node', type: 'socks5',
      server: 'proxy.invalid', port: 1080, username: 'synthetic', password: 'native-node-canary' }] });
    await click('source-import');
    if (element('source-input').value !== '') throw new Error('offline input not cleared');
    stage = 'exit.create';
    select('node-select', 'Native node · socks5');
    element('exit-name').value = 'Native exit';
    element('exit-port').value = '31971';
    await click('exit-create');
    if (!element('exits').textContent.includes('Native exit') || !element('exits').textContent.includes('期望停用'))
      throw new Error('missing stopped native exit');
    for (const canary of ['native-url-canary', 'native-node-canary'])
      if (document.body.textContent.includes(canary)) throw new Error('native secret rendered');
    checks.push('installed native page imports synthetic source and creates a stopped immutable exit');
    stage = 'core.import';
    if (element('core-select').options.length === 0) {
      const archive = await fetch(`__mps/archive?fixture=${fixture}`);
      if (!archive.ok) throw new Error('missing pinned archive');
      const transfer = new DataTransfer();
      transfer.items.add(new File([await archive.arrayBuffer()], 'official.gz'));
      element('core-file').files = transfer.files;
      element('core-confirm').checked = true;
      await click('core-import');
      element('core-confirm').checked = true;
      await click('core-activate');
    }
    stage = 'exit.enable';
    select('runtime-exit-select', 'Native exit · 期望停用');
    element('runtime-confirm').checked = true;
    await click('exit-enable');
    if (!element('exits').textContent.includes('期望启用 · running')) throw new Error('native core not running');
    element('runtime-confirm').checked = true;
    await click('exit-disable');
    if (!element('exits').textContent.includes('期望停用 · stopped')) throw new Error('native core not stopped');
    element('runtime-confirm').checked = true;
    await click('runtime-reset');
    checks.push('installed native page verifies pinned core, explicitly starts and stops it, then releases owned runtime');
    stage = 'exit.delete';
    select('exit-select', 'Native exit · 期望停用');
    element('exit-confirm').checked = true;
    await click('exit-delete');
    select('source-select', 'Native test source');
    element('source-confirm').checked = true;
    await click('source-delete');
    checks.push('installed native page deletes unbound stopped exit and its source through fixed authenticated commands');
    element('disconnect').click();
    await wait(() => element('status').textContent === '已断开连接。');
    if (!element('profile').hidden || !element('management').hidden || !element('runtime-management').hidden)
      throw new Error('native disconnect retained view');
    checks.push('installed native disconnect clears all profile and operation views');
    await report({ ok: true, checks });
  } catch { await report({ ok: false, checks, stage, error: 'NATIVE_UI_EXPECTATION_FAILED' }); }
})();
