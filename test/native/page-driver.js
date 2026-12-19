// Test-only DOM driver, appended to a temporary copy of the product app.js.
// Product event handlers, fetch, SDK replies and server responses stay intact.
(() => {
  const send = value => parent.postMessage({ protocol: 'mps-native-ui', ...value }, '*');
  send({ phase: 'loaded', parentIsSelf: parent === window });
  let last;
  const observe = () => {
    const text = document.getElementById('status').textContent;
    const phase = text.includes('配对成功') ? 'paired'
      : text.includes('已断开') ? 'disconnected'
      : text.includes('连接已失效') || text.includes('读取失败') ? 'expired'
      : text.includes('配对失败') ? 'failure' : null;
    if (!phase || phase === last) return;
    last = phase;
    send({ phase, formHidden: document.getElementById('pair-form').hidden });
  };
  new MutationObserver(observe).observe(document.getElementById('status'), {
    childList: true, characterData: true, subtree: true,
  });
  addEventListener('message', event => {
    if (event.source !== parent || event.data?.protocol !== 'mps-native-command') return;
    if (event.data.operation === 'pair') {
      document.getElementById('code').value = event.data.code;
      document.getElementById('connect').click();
    } else if (event.data.operation === 'disconnect') document.getElementById('disconnect').click();
    else if (event.data.operation === 'read') document.getElementById('refresh').click();
  });
  (async () => {
    try {
      const response = await fetch('api/state', { credentials: 'omit', cache: 'no-store', redirect: 'error',
        signal: AbortSignal.timeout(4000) });
      send({ phase: 'ready', anonymous: response.status, anonymousBlocked: response.status === 401,
        protocol: location.protocol });
    } catch {
      // Independent backend audit must still witness the actual HTTP 401.
      send({ phase: 'ready', anonymous: null, anonymousBlocked: true, protocol: location.protocol });
    }
  })();
})();
