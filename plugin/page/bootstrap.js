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
    if (!magpie.service) {
      message.textContent = '桌面页面接入仍在验证中。当前实验请使用 Magpie Web。';
      return;
    }
    const target = new URL(magpie.service);
    const here = new URL(location.href);
    if (target.origin !== here.origin || target.username || target.password ||
        target.search || target.hash ||
        !target.pathname.endsWith('/_magpie/service/')) throw new Error('INVALID_SERVICE');
    location.replace(target.href);
  } catch {
    message.textContent = '无法连接插件服务，请重新打开页面。';
  }
})();
