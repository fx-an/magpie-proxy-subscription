import { requestPagePairing } from './src/page-pairing.mjs';

const args = process.argv.slice(2);
const manage = args[0] === '--manage';
const path = manage ? args[1] : args[0];
if (!path || args.length !== (manage ? 2 : 1)) {
  console.error('Usage: bun plugin/pair.mjs [--manage] <absolute-private-handoff-file>');
  process.exitCode = 1;
} else {
  try {
    const pairing = await requestPagePairing(path, { scope: manage ? 'manage' : 'read' });
    if (manage) console.log('此码允许修改订阅和停用出口配置。不会授予账号管理权限。');
    console.log('请在代理订阅页面输入以下一次性配对码，两分钟内有效。');
    console.log(pairing.code);
  } catch {
    console.error('无法签发配对码。请确认插件服务正在运行，且文件属于当前用户并保持私有。');
    process.exitCode = 1;
  }
}
