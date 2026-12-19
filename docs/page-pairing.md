# 原版 Magpie 的页面配对实验

2026-12-19。本轮实现保持 Magpie 原版，使用已有的 `magpie.page.service` 和用户主动输入的一次性配对码。目标先验证页面到插件服务的认证链路。

此前把“宿主没有秘密 bootstrap API”进一步解释成“必须改 Magpie 才能继续”，推论过强。它限制了自动交付秘密的那一种设计。用户可以通过独立的本机命令签发配对码，由插件自己的后台验证并建立会话。

## 已实现的连接流程

1. 插件入口默认保持无 profile、钥匙串和代理启动行为。仅在选项 `experimentalPageService: true` 时启用实验服务。
2. 静态入口通过实际 parent/SDK 握手取得 `magpie.service`。Web 页面导航到宿主提供的服务路径。服务地址不带插件控制凭据。
3. 服务仅监听 `127.0.0.1`，公开页面壳、脚本和样式。匿名请求不能读取状态，也不能取得配对码。
4. 服务在当前 Magpie 配置目录下的私有插件目录写入 `page-service-<port>.json`。文件只供本机配对命令读取，包含本次运行的签发凭据和实例标识。文件在 POSIX 上为 `0600`，父目录为 `0700`。Windows 使用现有私有 ACL 检查。
5. 本机命令验证文件权限，只连接文件中指定的精确 loopback 地址，携带签发凭据请求一次性码。页面不能调用这个签发入口。
6. 用户把两分钟内有效的一次性码输入页面。服务消费该码，换发一个十五分钟有效的页面会话。并发消费同一码只有一个成功。
7. 页面会话只存在于脚本内存中，通过 `Authorization` 请求固定的只读连接状态接口。会话不写入 URL、Cookie、浏览器存储或 Magpie options，也不向页面交付 profile control token。
8. 每个页面单独配对、单独断开。服务重启后旧配对码、会话和签发凭据全部失效，需要显式重新配对。

`Origin: null`、`Host` 和宿主 service 路径只参与传输边界检查。授权依据是用户取得的一次性码及后续会话。没有创建匿名 token bootstrap 接口。

当前会话只允许读取 `{status: "paired", instance, profileConnected: false}`。本轮没有打开 managed profile、系统钥匙串、订阅或账号，也没有启动内核和代理。将这些后续操作接到本会话上时，还需分别限定权限、确认范围和完成业务验收。

## 本地复跑

本机新增配对测试 13/13 通过，与既有后台联合回归为 209/209。固定宿主清单测试通过。
官方 v0.1.6730 Web 的完整实测两次通过七项检查，包含两个独立页面与真实宿主重启。
具体证据和未验范围见[兼容性记录](compatibility-evidence.md#v016730-原版-web-的一次性配对实测)。

实现提交 `7ea3a4aa4bbc10ccb5efb13aa1f85f5146f6cdb9` 的六平台后台工作流
`50465771642` 已整体成功，六个任务均通过各自适用的测试与原生内核步骤。
该结果独立于本机官方 Web 浏览器实验，其他平台真实 GUI 配对继续待验。

下面的 Bun 命令使用仓库固定工具链。需要允许临时 loopback 监听。

```sh
BUN_INSTALL_AUTO=disable .tools/bun-1.4.2/bun test --timeout 120000 test/page-service.test.mjs
```

实验服务在隔离的 Magpie 配置中显式启用。配置选项只有 `experimentalPageService` 与端口，不放任何秘密。本机配对命令的参数是该实验服务生成的私有交接文件。

```sh
.tools/bun-1.4.2/bun plugin/pair.mjs /absolute/private/config/magpie-proxy-subscription/page-service-3477.json
```

官方宿主实验使用 `test/page-web-experiment.mjs`，参数依次为现有 Magpie 可执行文件、Playwright 模块入口和浏览器可执行文件。脚本创建全新 HOME、配置目录、缓存和浏览器会话，关闭账号和系统钥匙串发现，阻止公网请求，结束时关闭自己启动的宿主与浏览器。其结果不会冒充 native WKWebView、真实账号或完整业务功能验收。

```sh
node test/page-web-experiment.mjs /absolute/magpie /absolute/playwright/index.js /absolute/chrome
```

## 后续验收

- 将实际 profile 的脱敏只读视图接到已配对会话，验证两个页面读到同一个 profile。
- 在官方桌面宿主上验证 loopback 页面导航与配对。当前静态入口在桌面 `service` 为空时显示待验提示，不自动访问猜测端口。
- 加入订阅和出口操作，逐项验证代次、确认、未知结果和重启后的处理。
- 通过官方 Management API 接入账号预览、保存、读回及解绑，再补真实账号的小范围授权实验。
- 保留六平台后台和真实宿主的独立支持状态。配对通过不会自动放行正式发布。
