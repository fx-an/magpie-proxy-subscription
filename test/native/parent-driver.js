// Test-only stock-root DOM driver. Never fabricates SDK or API responses.
(() => {
  const evidence = { parentProtocol: location.protocol, events: [] };
  let paired = 0, reloaded = false, documentPairingIssued = false;
  const debug = value => fetch('/__mps_native/event', { method: 'POST', body: JSON.stringify(value) });
  debug({ phase: 'parent-driver-started', protocol: location.protocol });
  addEventListener('error', event => debug({ phase: 'parent-error', message: event.message }));
  addEventListener('unhandledrejection', () => debug({ phase: 'parent-unhandled-rejection' }));
  const report = value => fetch('/__mps_native/report', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...value, evidence }),
  });
  const frame = () => document.querySelector('iframe.plugin-frame');
  const command = value => frame().contentWindow.postMessage({ protocol: 'mps-native-command', ...value }, '*');
  const pair = async () => {
    const response = await fetch('/__mps_native/code', { method: 'POST' });
    if (!response.ok) throw new Error('pairing_cli_failed');
    command({ operation: 'pair', code: (await response.json()).code });
  };
  addEventListener('message', event => {
    if (event.data?.protocol !== 'mps-native-ui') return;
    debug({ phase: 'ui-message', messagePhase: event.data.phase,
      sourceMatches: event.source === frame()?.contentWindow, origin: event.origin });
    if (event.source !== frame()?.contentWindow) return;
    (async () => {
      const data = { ...event.data, origin: event.origin, source: true };
      evidence.events.push(data);
      debug(data);
      if (event.origin !== 'null' || data.phase === 'failure') throw new Error('invalid_native_event');
      if (data.phase === 'bootstrap') {
        if (data.nativeServiceEmpty !== true) throw new Error('expected_native_service');
        documentPairingIssued = false;
      } else if (data.phase === 'loaded' && !documentPairingIssued) {
        documentPairingIssued = true;
        await pair();
      } else if (data.phase === 'ready') {
        if (data.anonymousBlocked !== true || data.protocol !== 'http:') throw new Error('anonymous_not_rejected');
      } else if (data.phase === 'paired') {
        if (!data.formHidden) throw new Error('pairing_form_not_hidden');
        paired++;
        if (paired === 1) command({ operation: 'disconnect' });
        else if (paired === 2) {
          const response = await fetch('/__mps_native/restart', { method: 'POST' });
          if (!response.ok) throw new Error('restart_failed');
          command({ operation: 'read' });
        } else if (paired === 3 && reloaded) await report({ phase: 'finished' });
        else throw new Error('unexpected_pairing');
      } else if (data.phase === 'disconnected') {
        if (data.formHidden) throw new Error('pairing_form_not_restored');
        await pair();
      } else if (data.phase === 'expired' && !reloaded) {
        reloaded = true;
        // The element retains the original stock entry URL after its child
        // navigates to loopback. Reload through the genuine bridge and SDK.
        frame().src = frame().src;
      }
    })().catch(error => report({ phase: 'failure', reason: error.message }));
  });
  const timer = setInterval(() => {
    const button = [...document.querySelectorAll('button[data-plugin-page]')]
      .find(item => item.textContent.includes('代理订阅'));
    if (button) { clearInterval(timer); debug({ phase: 'opening-plugin-page' }); button.click(); }
  }, 100);
  setTimeout(() => { clearInterval(timer); report({ phase: 'timeout' }); }, 60000);
})();
