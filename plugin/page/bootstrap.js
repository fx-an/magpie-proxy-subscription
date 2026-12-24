/* global magpie */
(async () => {
  const message = document.getElementById('message');
  const status = document.getElementById('status');
  try {
    await magpie.ready;
    const options = await magpie.options.get();
    if (options?.experimentalPageService !== undefined && options.experimentalPageService !== true) {
      if (status) status.textContent = '功能尚未启用';
      message.textContent = '插件已安装，管理页面尚未开启。请在 Magpie 的本插件选项中启用 experimentalPageService。启用后打开管理页面即可使用，订阅、运行和账号功能按各自开关开放。';
      return;
    }
    const here = new URL(location.href);
    if (!magpie.service) {
      if (here.username || here.password || !((here.protocol === 'wails:' && here.host === 'localhost') ||
          (here.protocol === 'http:' && here.host === 'wails.localhost')))
        throw new Error('INVALID_NATIVE_ORIGIN');
      const port = options?.port === undefined ? 3477 : options.port;
      if (!Number.isInteger(port) || port < 1024 || port > 65535)
        throw new Error('INVALID_NATIVE_PORT');
      // A public port only locates the service. It grants no access to data.
      // The destination enforces its own password or legacy pairing login.
      location.replace(`http://127.0.0.1:${port}/`);
      return;
    }
    const target = new URL(magpie.service);
    if (target.origin !== here.origin || target.username || target.password ||
        target.search || target.hash ||
        !target.pathname.endsWith('/_magpie/service/')) throw new Error('INVALID_SERVICE');
    location.replace(target.href);
  } catch {
    if (status) status.textContent = '连接失败';
    message.textContent = '无法连接插件服务，请重新打开页面。';
  }
})();
