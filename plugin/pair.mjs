import { requestPagePairing, readPairingAdminKey } from './src/page-pairing.mjs';

const args = process.argv.slice(2);
const scoped = ['--manage', '--operate', '--accounts', '--setup', '--reset-password'].includes(args[0]);
const scope = args[0] === '--setup' ? 'setup' : args[0] === '--reset-password' ? 'reset-password' : args[0] === '--accounts' ? 'accounts' : args[0] === '--operate' ? 'operate' : args[0] === '--manage' ? 'manage' : 'read';
const path = scoped ? args[1] : args[0];
if (!path || args.length !== (scope === 'accounts' ? 4 : scoped ? 2 : 1)) {
  console.error('Usage: bun plugin/pair.mjs [--setup|--reset-password|--manage|--operate] <absolute-private-handoff-file>');
  console.error('Accounts: bun plugin/pair.mjs --accounts <handoff-file> <loopback-Magpie-base-URL> <private-admin-key-file>');
  process.exitCode = 1;
} else {
  try {
    const pairing = await requestPagePairing(path, { scope,
      ...(scope === 'accounts' ? { admin: { baseUrl: args[2], adminKey: readPairingAdminKey(args[3]) } } : {}),
    });
    if (scope === 'setup' || scope === 'reset-password') console.log('此码只用于首次设置或恢复管理密码，两分钟内有效。密码恢复会退出全部页面，不会修改订阅、代理运行或账号关联。');
    if (scope === 'operate') console.log('此码还允许运行内核、启停或切换出口及定时抓取。不会授予账号管理权限。');
    if (scope === 'accounts') console.log('此码仅允许 Codex 账号代理预览、绑定和恢复。页面会话十五分钟后失效，管理密钥只留在后台内存，不会自动创建或持久化，原密钥须另行撤销。');
    if (scope === 'manage' || scope === 'operate') console.log('此码允许修改订阅和停用出口配置。不会授予账号管理权限。');
    console.log(['setup', 'reset-password'].includes(scope) ? '请在页面的初始化或恢复密码区域输入以下一次性码。' : '请在代理订阅页面输入以下一次性配对码，两分钟内有效。');
    console.log(pairing.code);
  } catch {
    console.error(['setup', 'reset-password'].includes(scope)
      ? '当前版本默认无需管理密码或初始化码，请直接打开管理页面。若连接旧兼容服务，请检查其状态及私有文件。'
      : '无法签发配对码。请确认插件服务正在运行，且文件属于当前用户并保持私有。');
    process.exitCode = 1;
  }
}
