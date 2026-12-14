// THROWAWAY: real magpie.options bridge, no real management key or accounts.
(async () => {
  const output = document.getElementById('result');
  try {
    await magpie.ready;
    const options = await magpie.options.get();
    if (!options.controlToken) {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      options.controlToken = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
      // This intentionally exercises the real shared-host restart on options.
      await magpie.options.set(options);
      output.textContent = 'Control token saved; reopening the bootstrap after host restart…';
      location.reload();
      return;
    }
    if (!magpie.service) throw new Error('This probe requires the real web service bridge');
    const service = new URL(magpie.service, location.href);
    service.hash = new URLSearchParams({ control: options.controlToken }).toString();
    location.replace(service.href);
  } catch (error) {
    output.textContent = 'P0 bootstrap failed: ' + error.message;
    parent.postMessage({ protocol: 'magpie-p0-bootstrap', phase: 'error', error: error.message }, '*');
  }
})();
