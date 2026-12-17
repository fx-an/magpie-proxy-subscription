// THROWAWAY DOM observer/driver appended only to stock root HTML.
// Does not replace fetch, api, SDK, parent handlers or any response.
(() => {
  const evidence = { parentProtocol: location.protocol, bootstrap: false, events: [] };
  let readyCount = 0;
  let reconnectStarted = false;
  const send = value => fetch('/_p0/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  addEventListener('error', e => { if (e.message) send({ phase: 'driver-error', error: e.message }); });
  addEventListener('message', e => {
    if (e.data?.protocol !== 'p0-native') return;
    const frame = document.querySelector('iframe.plugin-frame');
    if (!frame || e.source !== frame.contentWindow) return;
    const value = { ...e.data, origin: e.origin, source: true };
    evidence.events.push(value);
    if (value.phase === 'bootstrap') { evidence.bootstrap = value.nativeServiceEmpty; return; }
    if (value.phase === 'error') { send({ phase: 'failure', evidence }); return; }
    if (value.phase === 'ready') {
      readyCount++;
      if (!Object.values(value.checks).every(Boolean) || value.status.running ||
          (readyCount === 1 && value.status.starts !== 0) ||
          (readyCount === 2 && value.status.starts !== 1) || readyCount > 2) {
        send({ phase: 'failure', evidence }); return;
      }
      if (readyCount === 1) frame.contentWindow.postMessage({ protocol: 'p0-native-test-command', operation: 'start' }, '*');
      else if (reconnectStarted) send({ phase: 'finished', evidence });
    }
    if (value.phase === 'start') frame.contentWindow.postMessage({ protocol: 'p0-native-test-command', operation: 'stop' }, '*');
    if (value.phase === 'stop' && !reconnectStarted) {
      reconnectStarted = true;
      frame.contentWindow.postMessage({ protocol: 'p0-native-test-command', operation: 'reconnect' }, '*');
    }
  });
  const timer = setInterval(() => {
    const button = [...document.querySelectorAll('button[data-plugin-page]')].find(x => x.textContent.includes('P0 native bootstrap fixture'));
    if (button) { clearInterval(timer); button.click(); }
  }, 100);
  setTimeout(() => { clearInterval(timer); send({ phase: 'timeout', evidence }); }, 45000);
})();
