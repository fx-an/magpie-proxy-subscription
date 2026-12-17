// THROWAWAY native-only bootstrap. The stock SDK/parent supply all replies.
async function bootstrap() {
  try {
    await magpie.ready;
    if (magpie.service !== '') throw new Error('Expected native empty service');
    const options = await magpie.options.get();
    if (!Number.isInteger(options.port) || options.port < 1024 || options.port > 65535) throw new Error('Invalid fixture port');
    if (!options.controlToken) {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      options.controlToken = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
      await magpie.options.set(options);
      location.reload();
      return;
    }
    if (!/^[A-Za-z0-9_-]{43}$/.test(options.controlToken)) throw new Error('Invalid control token');
    parent.postMessage({ protocol: 'p0-native', phase: 'bootstrap', nativeServiceEmpty: magpie.service === '' }, '*');
    const ui = new URL(`http://127.0.0.1:${options.port}/`);
    ui.hash = new URLSearchParams({ control: options.controlToken }).toString();
    // Keep this static page in the iframe's history. The native UI can
    // return here so the actual parent SDK rereads current options.
    location.assign(ui.href);
  } catch (error) {
    document.getElementById('result').textContent = error.message;
    parent.postMessage({ protocol: 'p0-native', phase: 'error', error: error.message }, '*');
  }
}

addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});
void bootstrap();
