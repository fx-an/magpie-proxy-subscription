// Appended to an isolated product copy. The installed native parent, SDK,
// account handlers, Management API and profile credential provider stay real.
(async () => {
  const fixture = '__MPS_FIXTURE__';
  const authorizationMode = __MPS_AUTHORIZATION_MODE__;
  const realOpen = __MPS_NATIVE_OPEN__;
  const checks = [];
  let stage = 'pair';
  const element = id => document.getElementById(id);
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const wait = async predicate => {
    for (let i = 0; i < 1200; i++) {
      if (predicate()) return;
      await pause(50);
    }
    throw new Error('native account expectation timed out');
  };
  const report = data => fetch(`__mps/result?fixture=${fixture}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const click = async (id, expected = '账号操作已完成。') => {
    stage = id;
    await wait(() => !element(id).disabled);
    element(id).click();
    await wait(() => element('status').textContent.includes(expected));
  };
  try {
    if (location.protocol !== 'http:' || location.hostname !== '127.0.0.1' || parent === window)
      throw new Error('not installed native iframe');
    const response = await fetch(`__mps/code?fixture=${fixture}`);
    if (!response.ok) throw new Error('pairing unavailable');
    if (authorizationMode) {
      stage = 'automatic local connection';
      if(document.querySelectorAll('[role=tab]').length!==2)throw new Error('two-tab navigation missing');
      await wait(() => !element('authorization-panel').hidden);
      if (document.getElementById('auth-password') || document.getElementById('auth-setup-code')) throw new Error('password form retained');
      await wait(() => !element('profile').hidden && !element('accounts-connection').hidden);
      if (!element('account-management').hidden || element('management').hidden)
        throw new Error('account permission granted before consent');
      checks.push('official native iframe connects without a password or setup code and does not grant account permission');
      stage = 'account connection wizard';
      element('account-auth-confirm').checked = true;
      element('account-auth-connect').click();
      await wait(() => !element('account-management').hidden && element('auth-status').textContent.includes('连接已确认'));
      if (element('management').hidden) throw new Error('configuration permission lost');
      checks.push('native wizard creates a dedicated key through the official CLI and grants account and configuration capabilities together');
    } else {
      element('code').value = (await response.json()).code;
      element('connect').click();
      // The dashboard immediately lists accounts after pairing. Its completion
      // can replace the pairing notice before this polling loop sees it.
      // Wait for the actual granted capability and completed profile read.
      await wait(() => !element('profile').hidden && globalThis.mpsPage?.accounts && !globalThis.mpsPage.busy);
      if (element('account-management').hidden || !element('management').hidden ||
          !element('runtime-management').hidden)
        throw new Error('incorrect account permission');
      checks.push('installed native parent and SDK open an independently authorized account page');
    }
    element('account-target').value = __MPS_TARGET_JSON__;
    element('account-target').dispatchEvent(new Event('input', { bubbles: true }));
    await click('account-observe');
    const option = [...element('account-exit-select').options]
      .find(row => row.textContent === 'Synthetic Exit · 期望停用');
    if (!option) throw new Error('missing native exit');
    element('account-exit-select').value = option.value;
    await click('binding-create');
    await click('binding-preview-change', '预览已生成');
    const preview = await fetch(`__mps/verify?fixture=${fixture}&phase=preview`);
    if (!preview.ok) throw new Error('preview changed provider');
    checks.push('native account draft and change preview leave the complete provider state unchanged');
    element('account-confirm').checked = true;
    await click('binding-apply', '账号配置已读回确认');
    const applied = await fetch(`__mps/verify?fixture=${fixture}&phase=applied`);
    if (!applied.ok) throw new Error('binding readback mismatch');
    if (!element('status').textContent.includes('出口健康与实际流量未验证'))
      throw new Error('health boundary absent');
    checks.push('native account confirmation saves through the official API and exact complete readback succeeds');
    await click('binding-preview-restore', '预览已生成');
    element('account-confirm').checked = true;
    await click('binding-apply', '账号配置已读回确认');
    const restored = await fetch(`__mps/verify?fixture=${fixture}&phase=restored`);
    if (!restored.ok) throw new Error('restoration mismatch');
    element('account-confirm').checked = true;
    await click('binding-release');
    await click('account-observe');
    if (!element('account-summary').textContent.includes('尚无本地绑定'))
      throw new Error('local binding retained');
    checks.push('native page restores inherit and complete provider state before releasing the local binding');
    if (authorizationMode) {
      stage = 'disconnect account management';
      element('account-auth-confirm').checked = true;
      element('account-auth-disconnect').click();
      await wait(() => element('auth-status').textContent.includes('连接已清理'));
      // Capability refresh emits a profile read before the auth action reports
      // success. Wait for that read to finish before checking the final view.
      await wait(() => element('account-management').hidden && !element('management').hidden);
      if (!element('account-management').hidden || element('management').hidden)
        throw new Error('incorrect disconnect capabilities');
      checks.push('native wizard revokes its dedicated key after restoring and releasing bindings while configuration login remains active');
    }
    element('disconnect').click();
    await wait(() => element('status').textContent === (authorizationMode ? '已断开当前页面。' : '已断开连接。'));
    if (!element('profile').hidden || !element('account-management').hidden ||
        element('account-target').value !== '')
      throw new Error('native account disconnect retained view');
    checks.push('native account disconnect clears authorization and account views');
    if (realOpen) {
      stage = 'trusted browser opening click';
      element('open-in-browser').checked = true;
      element('open-in-browser').dispatchEvent(new Event('change', { bubbles: true }));
      element('open-management').scrollIntoView({ block: 'center' });
      let trusted = false;
      element('open-management').addEventListener('click', event => { trusted = event.isTrusted; }, { once: true });
      await fetch(`__mps/ready-open?fixture=${fixture}`, { method: 'POST' });
      await wait(() => trusted && element('auth-status').textContent.includes('已请求在系统浏览器打开'));
      checks.push('trusted native user click opens the fixed credential-free browser entry through the official host');
    }
    await report({ ok: true, checks });
  } catch {
    await report({ ok: false, checks, stage, error: 'NATIVE_ACCOUNT_EXPECTATION_FAILED',
      status: element('status')?.textContent, authStatus: element('auth-status')?.textContent,
      accountHidden: element('account-management')?.hidden, managementHidden: element('management')?.hidden });
  }
})();
