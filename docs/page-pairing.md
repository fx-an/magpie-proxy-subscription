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

默认入口的会话仍只读取 `{status: "paired", instance, profileConnected: false}`，不打开 managed profile 或系统钥匙串。显式设置 `profileEnabled: true` 后，正式入口会接入系统凭据提供方，供已配对页面首次创建或打开托管配置。该入口已在临时配置、真实 macOS 凭据提供方和本机原版 Magpie Web 中通过实测，日常配置没有启用。

## 已配对页面的配置只读视图

后台调用 `startMagpiePageHost({ configDirectory, port, profileManager })`，将既有 `createMagpieProfileManager` 创建的专用管理器接到服务。`profileManager` 是后台依赖，页面、URL 和 Magpie options 均不能指定密钥提供方或目录。服务拥有其打开的 store 句柄，调用方不得与其他服务共用该句柄。

- `GET /api/state` 的 `profileConnected` 表示后台是否已接入管理器。此请求不打开配置，也不认证配置密钥是否可用。
- 只有通过页面会话认证的 `GET /api/profile` 才首次打开或创建托管配置。同一服务的并发页面共用一次打开。默认入口没有注入管理器，访问此接口返回固定的 `profile_unavailable`。
- 页面只展示订阅、节点和出口的白名单字段。与已有控制服务共用 `public-state.mjs`，不返回订阅地址、节点连接、出口认证、profile control token、绑定记录或管理 key。
- 响应明确带 `runtimeObserved: false`。页面显示运行状态尚未接入，空的运行观察列表不能被解释为出口已经停止。此路径不创建内核运行器、调度器或账号适配器。
- 名称通过 `textContent` 显示。断开、读取失败或会话失效时立即清除旧配置显示。并发读取使用页面代次，迟到响应不能恢复旧视图。
- 此接口只允许 GET，响应上限 8 MiB。打开失败返回固定错误，不回显钥匙串或数据库诊断。新认证请求可显式重试打开，不后台重放。异步打开期间撤销或过期的会话不能取得结果。
- 服务关闭时等待已经发起的打开结束，并关闭成功打开的专用句柄。没有发生配置读取时不会为清理而打开配置。

这里的“只读”限定页面业务接口。托管管理器首次打开时仍可能初始化数据库或执行既有迁移。真实 macOS 凭据提供方与正式入口的隔离实测已通过，测试只创建并精确删除随机测试项。日常配置、其他平台凭据提供方与业务写入仍待验。

## 本地复跑

本轮本机页面服务测试 21/21 通过，与既有后台联合回归为 217/217。固定宿主清单测试通过。
官方 v0.1.6730 Web 的完整实测两次通过七项检查，包含两个独立页面与真实宿主重启。
具体证据和未验范围见[兼容性记录](compatibility-evidence.md#v016730-原版-web-的一次性配对实测)。

实现提交 `7ea3a4aa4bbc10ccb5efb13aa1f85f5146f6cdb9` 的六平台后台工作流
`50465771642` 已整体成功，六个任务均通过各自适用的测试与原生内核步骤。
该结果独立于本机官方 Web 浏览器实验，其他平台真实 GUI 配对继续待验。

下面的 Bun 命令使用仓库固定工具链。需要允许临时 loopback 监听。

```sh
BUN_INSTALL_AUTO=disable .tools/bun-1.4.2/bun test --timeout 120000 test/page-service.test.mjs
```

实验服务在隔离的 Magpie 配置中显式启用。配置选项为实验开关、端口和可选的 `profileEnabled` 布尔值，不放任何秘密。本机配对命令的参数是该实验服务生成的私有交接文件。

```sh
.tools/bun-1.4.2/bun plugin/pair.mjs /absolute/private/config/magpie-proxy-subscription/page-service-3477.json
```

官方宿主实验使用 `test/page-web-experiment.mjs`，参数依次为现有 Magpie 可执行文件、Playwright 模块入口和浏览器可执行文件。脚本创建全新 HOME、配置目录、缓存和浏览器会话，关闭账号和系统钥匙串发现，阻止公网请求，结束时关闭自己启动的宿主与浏览器。其结果不会冒充 native WKWebView、真实账号或完整业务功能验收。

```sh
node test/page-web-experiment.mjs /absolute/magpie /absolute/playwright/index.js /absolute/chrome
```

加入 `--profile` 会生成隔离的测试插件入口。该入口保持产品页面、配对服务和 SDK 引导不变，只从 `test/fixtures/page-profile.mjs` 注入合成密钥提供方及合成目录。测试密钥保存在临时目录，仅用于宿主重启复验，产品入口不导入此夹具。

```sh
node test/page-web-experiment.mjs /absolute/magpie /absolute/playwright/index.js /absolute/chrome --profile
```

2026-12-19 已在本机更新后的 Magpie **0.1.6758** 完成默认模式七项检查，以及配置模式十项检查。配置模式覆盖两个真实页面读取同一配置、敏感字段过滤、不可信名称按文本显示、单独断开清除显示，以及真实宿主重启后配置保留、旧会话拒绝和重新配对。详情见[兼容性证据](compatibility-evidence.md#v016758-原版-web-与临时配置只读视图)。

本批提交 `e14b060cd1b59cf9533c9ebb38d25a16ea053906` 的六平台工作流 `50468183487`
已整体成功。六个任务均通过各自适用的后台测试与原生内核步骤，Windows 额外通过 ACL 探针。
这些是后台平台结果，其他平台真实 Magpie GUI 与真实凭据仍待验。

## 后续验收

- 正式入口与真实 macOS 系统凭据的隔离实测已通过，继续补齐其他平台与实际发布版桌面的生命周期验收。
- native 已支持经真实 SDK 握手后的严格 loopback 导航，并通过缓存源码的真实 Wails/WKWebView 配对、撤销、宿主重启和重新配对。仍需已安装原生应用完整验收，详情见[桌面配对与系统凭据验证](native-page-validation.md)。
- 订阅和停用出口页面操作已完成本机官方 Web 合成验证，继续原生管理操作与运行控制。
- 通过官方 Management API 接入账号预览、保存、读回及解绑，再补真实账号的小范围授权实验。
- 保留六平台后台和真实宿主的独立支持状态。配对通过不会自动放行正式发布。

## 订阅与停用出口管理已接入

普通码继续只读。`--manage` 由本机私有签发端授予配置管理权限，页面不能自行升级。
支持的固定操作、确认、代次检查、内存回执与未知结果处理见[页面管理](page-management.md)。
本机官方 0.1.6758 Web 的管理实验十五项检查通过，真实业务账号和运行控制仍待接入。
