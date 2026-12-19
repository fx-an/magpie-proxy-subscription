import { requestPagePairing } from './src/page-pairing.mjs';

const args = process.argv.slice(2);
if (args.length !== 1) {
  console.error('Usage: bun plugin/pair.mjs <absolute-private-handoff-file>');
  process.exitCode = 1;
} else {
  try {
    const pairing = await requestPagePairing(args[0]);
    console.log('请在代理订阅页面输入以下一次性配对码，两分钟内有效。');
    console.log(pairing.code);
  } catch {
    console.error('无法签发配对码。请确认插件服务正在运行，且文件属于当前用户并保持私有。');
    process.exitCode = 1;
  }
}
