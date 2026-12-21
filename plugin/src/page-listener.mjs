// Magpie may start a replacement host while the previous host is exiting.
// Only retry binding the same loopback port. Never reuse a foreign listener.
export async function listenPageServer(server, port, { timeoutMs = 5000, retryMs = 100 } = {}) {
  const deadline = performance.now() + timeoutMs;
  while (true) {
    try {
      await new Promise((resolve, reject) => {
        const failed = error => { server.removeListener('listening', ready); reject(error); };
        const ready = () => { server.removeListener('error', failed); resolve(); };
        server.once('error', failed);
        server.once('listening', ready);
        try { server.listen({ host: '127.0.0.1', port, exclusive: true }); }
        catch (error) {
          server.removeListener('error', failed);
          server.removeListener('listening', ready);
          reject(error);
        }
      });
      return;
    } catch (error) {
      if (port !== 0 && error?.code === 'EADDRINUSE' && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, Math.min(retryMs, Math.max(0, deadline - performance.now()))));
        continue;
      }
      server.close();
      const code = ['EADDRINUSE', 'EACCES', 'EPERM', 'EADDRNOTAVAIL', 'EINVAL'].includes(error?.code)
        ? error.code : 'UNKNOWN';
      throw Object.assign(new Error(`PAGE_SERVICE_LISTEN_FAILED (${code})`), { code });
    }
  }
}
