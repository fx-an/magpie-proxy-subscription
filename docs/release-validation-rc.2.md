# rc.2 发布验证记录

2026-12-23，候选版本 `0.1.0-rc.2`。本记录区分当前本机验证、跨平台结果和公开发布操作。

## 发布前发现及修复

旧提交 `b512b94e0f58b4b5c965327cb0440e00dbc40a2c` 的 CI `51297027947` 未通过。两个 Windows 平台的独立运行权测试允许第二个后台取得锁，Windows x64 另有故意挂起的页面响应超过测试期限。macOS ARM64 当次任务取消，不能计作通过。

修复提交 `f08967a6a044449240fe0af11b0c4ed469c273e1` 将锁连接强引用保存至显式释放，拆分初始化提交与重新加锁，并在发布 owner 前断言事务仍持有。进程夹具加入强制 GC。页面测试中故意等待 64 次认证的请求使用覆盖完整序列的期限，普通请求期限不变。

该提交的 CI `51312715992` 六个平台全部成功，包含实际官方内核、系统凭据、固定官方原生账号页及包生命周期。运行权专项继续断言活动进程阻止对等启动、SIGKILL 后恢复与并发接管唯一性，没有跳过原失败断言。

## 本机结果

| 范围 | 结果 | 本机证据 |
| --- | --- | --- |
| 全部产品测试 | 516 通过，0 失败，40 文件 | `runtime/release-rc.2/evidence/product-tests.log` |
| 修复专项 | 46 通过，0 失败 | 临时日志 `mps-release-fix-tests.log` |
| 新候选打包 | 5 通过，0 失败 | `runtime/release-rc.2/evidence/package-tests.log` |
| 官方 Magpie 隔离 CLI | 三项通过，版本 `0.1.7178` | `runtime/release-rc.2/evidence/install.log` |
| 内容审计 | 296 文件逐项摘要一致，两次归档字节相同，未检出已知个人数据与私钥标记 | `runtime/release-rc.2/evidence/content-audit.json` |
| 双入口浏览器 | 49 项通过，隔离 Chrome 与合成后台 | `runtime/release-rc.2/evidence/browser-proof.json` |
| 真实内核 | HTTP/SOCKS5 六条传输、共享测速、故障拒绝、同端口切换通过 | `runtime/release-rc.2/evidence/native.log` |
| 官方固定宿主 | 正常关闭、替换、SIGKILL 及 EndHosts 通过，455 个缓存源码和模块文件摘要未变 | `runtime/release-rc.2/evidence/host-lifecycle.log` |
| 已有截图 | 三张逐图检查，虚构账号、演示节点及模拟标识保留 | `docs/images/` 与 `docs/screenshots.md` |

打包测试含独立解压后运行，无仓库依赖和网络安装。CLI 实验使用全新配置、合成 profile 和 OS 沙箱，拒绝日常 HOME 及出站网络。宿主尝试拉取 partners 的请求被沙箱拒绝，该请求未成功。没有改动日常账号、订阅、默认代理或系统代理。

## 候选归档

- 文件为 `magpie-proxy-subscription-0.1.0-rc.2-543495b4033c.tgz`
- 完整 SHA-256 为 `543495b4033cebe5bf288f4714b1c2e6c876b9ff4b894210e385e39e36e6c4f8`
- 大小为 315621 字节，296 个文件，阶段 `release-candidate`
- 本地目录为 `runtime/release-rc.2/`，第二次构建为 `runtime/release-rc.2-repro/`

归档含代码、运行依赖、独立 README、MIT、YAML ISC、第三方来源和逐文件摘要。截图与仓库 docs 不进入插件包，已核对无内核、测试目录、profile、账号或真实订阅文件。标记扫描只能检查已知模式，不等于覆盖所有潜在敏感信息。

## 最终候选提交

最终候选提交为 `4c8722e6c1312f687b97524f2b6f063ce4f3c187`，CI 为 `51345141715`。版本、锁文件、随包说明与归档一致，本机 516 项产品测试已在该提交重跑通过。工作流 `51345141715` 第二次运行六个平台全部成功。第一次的 macOS 26 ARM64 因运行器容量不足未开始即取消，单独重跑后通过，其余五个平台保留原成功结果。额外工作流 `51349451799` 在 macOS 15 ARM64 检出同一候选 SHA，架构检查、全部 516 项产品测试、真实内核、系统凭据、固定官方原生账号页及包生命周期均通过。

六平台原始结果保存于 `runtime/release-rc.2/evidence/candidate-ci-run.json` 和 `candidate-ci-jobs.json`，完整日志为 `candidate-ci.log`。macOS 15 补跑结果为 `macos15-ci-jobs.json` 和 `macos15-ci.log`。后续提交只补充文档、问题模板和手动 CI 入口，未改变候选包内文件，最终重建摘要保持一致。

后续自动发布验证发现 gzip 头的 OS 字节导致不同系统构建摘要不同，已将新构建统一为平台中立字段。原先列出的准备包继续保留，包内文件未变，新自动构建的摘要与验证结果见[自动发布验证](automatic-release-validation.md)。

## 公开发布状态

尚未创建 `v0.1.0-rc.2` 或 `v0.1.0` 标签、GitHub Release 或上传资产。随后增加的自动发布工作流已扩展稳定版构建支持。正式版本仍需同步 manifest、lockfile、包内说明和对应发布说明并重新验包。本次按发布准备范围生成候选包和说明。

## 边界

固定六平台原生宿主仍为 Magpie `0.1.6758`。本机 `0.1.7178` 在本轮只重新执行隔离 CLI 包生命周期，不能扩大为该新版本的所有页面、真实账号及业务流量都已验收。本轮已重新执行上表列出的浏览器、真实内核和固定宿主实验。已安装应用中的真实绑定恢复记录属于前一批证据，见 `PROGRESS.md`，本轮未重复强杀用户本机后台或改写账号。当前包的已知限制见[发布说明](release-notes-0.1.0.md)。
