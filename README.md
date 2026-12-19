# Magpie Proxy Subscription

A planned third-party Magpie plugin for managing proxy subscriptions and dedicated proxy exits.

一个面向 Magpie 的第三方插件项目：管理代理订阅、选择节点，并为账号提供可复用的独立代理入口。

## Status / 当前状态

**v0.1.0 已完成 P2 订阅刷新、固定节点配置生成与离线校验的隔离实现。** 后台支持 HTTP、SOCKS5 节点和嵌套手选组。刷新计划默认关闭。官方归档的[离线导入](docs/core-offline-import.md)、[后台运行器](docs/core-runtime.md)与[宿主退出适配](docs/core-host-lifecycle.md)已完成隔离实现。稳定入口的 SOCKS5 与 HTTP 代理转发已通过本机合成目标及六平台后台 CI 的认证和转发测试，但尚未接入页面或账号操作。页面订阅控制、分组出口尚未接入。运行中快照切换已完成本机实现与合成验证。经过鉴权的本机只读控制通道组件已完成合成测试，但尚未接入页面或宿主。真实目标连通和正式宿主验收仍待完成。macOS 系统凭据提供方已通过临时配置的真实创建、跨进程重开与备份恢复，其他平台继续待验。六个平台的适配范围和待验项见[平台支持](docs/platform-support.md)。 [本地进度](PROGRESS.md) · [实施计划](docs/v0.1.0-plan.md)

**P0-A through P0-H cover native bootstrap, core lifecycle, synthetic account edits and recovery after interrupted writes. Production writes remain unverified. No usable plugin release is available yet.**

**2026-12-19 页面接入进展。** 已在本机 Magpie v0.1.6758 Web 中复验[一次性配对](docs/page-pairing.md)，无需修改 Magpie。配置只读视图也已通过临时 managed profile、合成数据和测试密钥提供方的真实页面实验，两个页面读到同一份订阅、节点和出口信息，宿主重启保留配置并拒绝旧会话。默认入口仍只读取连接状态，显式启用 `profileEnabled` 后的正式入口已通过真实 macOS 凭据与临时配置的原版 Web 实测。桌面入口已通过固定源码的真实 Wails/WKWebView 配对、撤销及插件宿主重启实验，已安装应用的原生 GUI 与业务写入继续待验。详见[桌面与凭据验证](docs/native-page-validation.md)。当前没有可用发布版。已增加本地可复现开发归档校验，归档不包含 Mihomo 内核。

P0-G 已在六组合成配置中验证改绑后恢复原代理。P0-H 验证了插件写锁与中断核对，管理接口联合回归每轮 170 个用例，连续三轮通过。正式管理 API 的最小保存与并发写入风险已复现，尚不能开放真实账号写入。当前没有可用插件，也没有经过验证的安装命令；实验代码不应安装到日常使用的 Magpie 中。

This is an independent project, not an official Magpie product. No affiliation or endorsement is implied.

Requirements and confirmed decisions: [docs/requirements.md](docs/requirements.md). Development uses isolated profiles and synthetic data. Installation and release require separate approval.

- [Domain model / 领域模型](docs/domain-model.md)
- [First-release design proposal / 首版设计提案](docs/design.md)
- [Upstream findings / 源码核查记录](docs/upstream-findings.md)
- [P0 verification / 隔离验证记录](docs/p0-verification.md)
- [P0-B public DTO limitations / 公开模型来源与保存边界](docs/p0-b-findings.md)
- [P0-C stock-Magpie constraints / 原版受限首版论证与保存语义门禁](docs/p0-c-findings.md)
- [P0-D first binding and reconnect / 首次绑定、旧代理保留与显式重连](docs/p0-d-findings.md)
- [P0-E host lifecycle and native chain / 宿主租约、原生桌面通道与隔离模式](docs/p0-e-findings.md)
- [P0-F fixed real-core lifecycle / 固定官方真实内核的锁、退出与明确重启](docs/p0-f-findings.md)
- [P0-G account binding and switching / 跨类型账号绑定、切换和原代理恢复矩阵](docs/all-account-types-audit.md)
- [P0-H write lock and recovery / 跨进程写锁与中断核对](spikes/p0/write-lock/README.md)
- [Draft acceptance matrix / 实施前验收矩阵](docs/acceptance-matrix.md)
- [Compatibility evidence / 固定源码与发布兼容性证据的区别](docs/compatibility-evidence.md)

## Motivation / 目标

Magpie already supports account-specific proxy addresses. This project explores adding subscription and node management without requiring users to maintain a separate proxy port configuration by hand.

Magpie 已支持按账号设置代理地址；本项目计划补齐代理订阅和节点管理，减少手动维护多个本地代理端口的工作。

Background: [Magpie issue #7394](https://github.com/yetone/magpie/issues/7394).

## Remaining technical gates / 待通过的技术门禁

- Lossless binding requests using only public Management API data, and an honest external-concurrency contract.
- The production read-only entry has an isolated v0.1.6758 Web experiment using real macOS credentials. Native pairing and plugin-host replacement pass a cached-stock-source Wails/WKWebView test. Installed native application acceptance, other OS credential stores, runtime ownership and business operations remain pending.
- [Frozen-node configurations](docs/v0.1.0-plan.md#固定节点配置与离线校验) pass offline checks with the ARM64 macOS core and the Intel core under Rosetta. Six platform artifacts and backend adapters are registered in the [platform matrix](docs/platform-support.md). The [offline registry](docs/core-offline-import.md) verifies and retains registered official artifacts. The [backend runtime](docs/core-runtime.md) owns child processes and forwards authenticated SOCKS5 and HTTP proxy requests through a stable loopback listener. [Host exit handling](docs/core-host-lifecycle.md) is tested with the pinned macOS source. Interrupted hosts retain their leases and refuse takeover. Live snapshot switching and backend ingress have local synthetic tests, and the account-binding batch passed the six-platform CI run `50184206986`. Real-target connectivity, official-host integration, page integration, automatic crash recovery and third-party license review remain pending.
- The [offline importer](docs/v0.1.0-plan.md#离线订阅导入) validates inline YAML/JSON and plain or Base64 URI lists. [Explicit fetching](docs/v0.1.0-plan.md#显式订阅抓取) is tested against synthetic local HTTPS services. [Scheduled refresh](docs/v0.1.0-plan.md#定时订阅刷新) is opt-in and requires an explicitly started backend scheduler. Group-based exits remain pending.

The experiments under `spikes/` are throwaway P0 evidence. Product development is underway in `plugin/`. Live account writes, installation and release remain gated.

## Security / 安全

- Never submit real subscription URLs, proxy passwords, private keys, or AI account credentials in issues, logs, screenshots, or commits.
- Examples and tests must use synthetic data, not personal subscriptions or accounts.
- The design must explicitly address local API authentication, secret storage, and failure behavior; no security guarantees are claimed at this stage.

## Licensing / 许可

The original code and documentation in this project are licensed under the [MIT License](LICENSE), copyright © 2026 FelixAn.

本项目自主编写的代码与文档采用 [MIT 许可证](LICENSE)。第三方依赖、Magpie 与单独管理的代理内核保留各自的许可；本项目的 MIT 声明不替代它们的许可或再分发要求。内核分发审查仍属于发布前的工作。

订阅与停用出口的管理页面已完成本机官方 Magpie Web 合成验证，使用独立管理配对与固定操作接口。未知写入结果须先核对，详情见[页面管理](docs/page-management.md)。此进展尚未完成正式发布条件。

本地分发校验：`.tools/bun-1.4.2/bun scripts/package-plugin.mjs`。结果标记为 `development-validation-only`，不上传、不发布，也不包含 Mihomo 二进制。

本地路径的[安装、原路径升级与移除说明](docs/install-upgrade-remove.md)已补齐，并通过官方 Magpie 0.1.6758 的隔离 CLI 实验。正式支持范围仍以验收矩阵为准。

Management API 适配器已连接加密绑定记录与[独立账号管理页面](docs/page-accounts.md)，具备预览确认、先持久化意图、完整读回、原代理恢复和未知结果只读核对。管理密钥通过本机私有文件交给后台，不进入页面或 options。官方 Web 的合成身份完整流程十五项通过，当前回归 318/318。日常账号完整流程、原生账号页面及其他平台 GUI 仍待验，此前真实保存错误原因仍未知，项目目前仍不能正式发布。
