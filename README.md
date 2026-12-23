# Magpie Proxy Subscription

A third-party Magpie plugin for managing proxy subscriptions and dedicated proxy exits, currently preparing its first release candidate.

一个面向 Magpie 的第三方插件项目：管理代理订阅、选择节点，并为账号提供可复用的独立代理入口。

## Status / 当前状态

**当前候选版本为 `0.1.0-rc.1`，尚未正式发布。** 在原版 Magpie `0.1.6758` 上，订阅与停用出口管理、固定官方内核导入、运行控制及多类型账号绑定页面均已接通。HTTP、SOCKS5 节点与嵌套手选组可导入，出口固定为所选节点快照。分组出口仍待实现。

- 官方 Web 页面已通过合成身份的完整账号绑定、继承恢复、非目标设置保留及丢响应后查询同一回执。
- 已安装 macOS ARM64 原生应用已通过订阅、运行和[账号页面](docs/native-installed-validation.md)验收。账号实验保留真实系统凭据提供方，临时副本追加 DOM 驱动和独立审计。
- 用户指定的真实 Codex Team 账号通过后台及已安装原生页面的完整绑定、读回、恢复及引用解除，原值与完整公开范围均已恢复，测试密钥与系统凭据已清理。
- 明确选择的候选版完整本机回归为 331/331，覆盖 28 个文件，其中产品测试 308 项。候选提交 `71f5bf3` 的六平台 CI 全部通过，包含实际内核传输、真实系统凭据、官方原生账号页面及离线包安装、升级和移除。

当前源码使用免密码管理页和账号连接向导，保留「代理」「账号配置」两个 Tab，并支持内置下载固定官方内核、VLESS TCP、Hysteria2 与 AnyTLS 订阅。AnyTLS 另支持原始及单层 Base64 链接列表，并合并重复连接。新增[节点测速与连接测试](docs/node-testing.md)、紧凑滚动列表、分组筛选及延迟排序。这些源码更新尚未写入旧候选归档，各批验证记录见进度文档。

订阅现支持[部分导入](docs/partial-import.md)，跳过不支持或无效的节点并展示原因。订阅标题旁的「测试连接」针对当前订阅全部节点，账号代理验证独立保留在账号页。

所有能力默认关闭。旧候选归档页面使用独立的只读、管理、运行或账号配对，账号管理另需用户提供原版 `admin local` 专用管理密钥。密钥经本机私有文件交给后台，不进入页面或插件 options，权限范围与限制见[账号页面说明](docs/page-accounts.md)。

本地候选归档可复现，不包含 Mihomo 内核。本地路径的安装、同 schema 原路径升级和移除已有官方 CLI 隔离验证，使用方法见[安装与移除](docs/install-upgrade-remove.md)。候选归档标为 `release-candidate`，包内包含独立使用说明。支持范围和限制见[首版候选说明](docs/release-notes-0.1.0.md)。

This project is independently maintained and has no affiliation with or endorsement from Magpie.

需求与已确认决定见[需求文档](docs/requirements.md)，当前证据与剩余缺口见[验收矩阵](docs/acceptance-matrix.md)和[进度](PROGRESS.md)。真实环境操作按用户明确授权执行，正式发布仍待批准。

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

## Release preparation / 发布准备

- 九个合成目标的逐类页面已通过，用户真实订阅和真实节点健康须按具体网络判断，当前没有真实 AI 请求的路由审计。
- 六个平台的官方原生账号页面均已通过，六平台真实凭据与后台 CI 的范围单独记录。
- 候选版本的归档、安装与六平台 CI 均已完成，当前等待正式公开发布授权。[许可证与来源说明](docs/release-license-audit.md)随归档保留，插件不分发内核。
- [管理适配器](docs/magpie-management-adapter.md)保存前后核对完整公开范围，外部客户端仍可能在读取与整表保存之间覆盖配置。此前一次真实保存报错的原因仍未知，后续真实后台完整流程已通过。
- 宿主异常退出后通过 SQLite 系统文件锁恢复已确认的账号及默认出口，保留原端口、固定节点和配置。旧版或未知运行记录继续保留待核对，具体边界见[自动恢复与订阅变化](docs/runtime-recovery-and-subscription-changes.md)。
- 订阅更新提示已保存代理的节点改名、参数变化和移除。确认更新可保留端口及账号绑定，订阅刷新本身不会切换出口。

`spikes/` 保存 P0 实验证据，产品实现位于 `plugin/`。测试通过与实际平台、账号和流量验收分别记录。

## Security / 安全

- Never submit real subscription URLs, proxy passwords, private keys, or AI account credentials in issues, logs, screenshots, or commits.
- Ordinary examples and automated tests use synthetic data. Explicit live-account acceptance requires a user-authorized target and private credential file.
- The design must explicitly address local API authentication, secret storage, and failure behavior; no security guarantees are claimed at this stage.

## Licensing / 许可

The original code and documentation in this project are licensed under the [MIT License](LICENSE), copyright © 2026 FelixAn.

本项目自主编写的代码与文档采用 [MIT 许可证](LICENSE)。第三方依赖、Magpie 与单独管理的代理内核保留各自的许可。插件归档包含 YAML ISC 声明和第三方来源说明，Mihomo 由用户另行取得固定官方归档并显式导入。

订阅与停用出口的管理页面已完成本机官方 Magpie Web 合成验证，使用独立管理配对与固定操作接口。未知写入结果须先核对，详情见[页面管理](docs/page-management.md)。此进展尚未完成正式发布条件。

本地分发校验使用 `.tools/bun-1.4.2/bun scripts/package-plugin.mjs`。候选结果标记为 `release-candidate`，不上传、不发布，也不包含 Mihomo 二进制。包清单继续保留 `private: true`，不发布到 npm。

本地路径的[安装、原路径升级与移除说明](docs/install-upgrade-remove.md)已补齐，并通过官方 Magpie 0.1.6758 的隔离 CLI 实验。正式支持范围仍以验收矩阵为准。

Management API 适配器已连接加密绑定记录与[独立账号管理页面](docs/page-accounts.md)，具备预览确认、先持久化意图、完整读回、原代理恢复和未知结果只读核对。真实账号后台与 macOS ARM64 原生账号页面已有分别记录的验收证据，正式发布缺口见上文。

[多类型账号矩阵](docs/account-types.md)已覆盖五类原生、自定义与预设 API Key、插件 OAuth/API 九个合成目标。丰富配置验收发现并修复了省略编辑字段会重置部分有效设置的问题，完整非目标持久设置比较已通过。

真实官方 Mihomo 的本机数据链已验证 HTTP CONNECT、绝对形式 GET 和 SOCKS5 入口，经两种认证节点转发，并验证双出口隔离、节点失败不直连和稳定入口切换。测试同时发现并修复 HTTP 方法首字节重复问题，详见[运行器验证](docs/core-runtime.md#官方内核真实数据传输)。

官方网关现已通过[完整合成数据链验收](docs/gateway-forwarding-validation.md)。请求经正式账号映射、产品出口及官方内核到达本机模拟供应商，节点关闭后网关返回 502 且目标计数不增加，原设置与临时资源均恢复或清理。`192374e` 的六平台运行 `50557471664` 和候选提交 `71f5bf3` 的运行 `50558227921` 均已全部成功。
