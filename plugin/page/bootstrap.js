/* global magpie */
(async () => {
  const message = document.getElementById('message');
  try {
    await magpie.ready;
    const options = await magpie.options.get();
    if (options?.experimentalPageService !== true) {
      message.textContent = '连接实验尚未开启。当前开发版暂不提供订阅和账号管理。';
      return;
    }
    const here = new URL(location.href);
    if (!magpie.service) {
      if (here.username || here.password || !((here.protocol === 'wails:' && here.host === 'localhost') ||
          (here.protocol === 'http:' && here.host === 'wails.localhost')))
        throw new Error('INVALID_NATIVE_ORIGIN');
      const port = options.port === undefined ? 3477 : options.port;
      if (!Number.isInteger(port) || port < 1024 || port > 65535)
        throw new Error('INVALID_NATIVE_PORT');
      // A public port only locates the service. It grants no access to data.
      // Native uses the same explicit, single-use pairing as the Web page.
      location.replace(`http://127.0.0.1:${port}/`);
      return;
    }
    const target = new URL(magpie.service);
    if (target.origin !== here.origin || target.username || target.password ||
        target.search || target.hash ||
        !target.pathname.endsWith('/_magpie/service/')) throw new Error('INVALID_SERVICE');
    location.replace(target.href);
  } catch {
    message.textContent = '无法连接插件服务，请重新打开页面。';
  }
})();
