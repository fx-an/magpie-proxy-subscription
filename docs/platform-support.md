# 平台与架构支持

本页保留固定基线及各批平台实验。`0.1.0-rc.2` 最新提交的 CI 状态见[发布验证记录](release-validation-rc.2.md)，不能把旧提交通过扩大为新版本已通过。

项目覆盖 macOS、Windows、Linux 各自的 x64 和 ARM64，当前 Mihomo 固定为 `v1.19.35`。2026-12-20 正在准备 `0.1.0-rc.1` 本地候选归档，尚未正式发布。当前发布前状态以[验收矩阵](acceptance-matrix.md)为准，下文早期 CI 数量保留为历史记录。

| 目标 | 官方资产和解包摘要 | 后台代码 | 实际执行证据 |
| --- | --- | --- | --- |
| macOS ARM64 | 已核对 | 已接入 | macOS 26 的后台、官方内核、真实系统凭据及官方原生账号页面 CI 通过，另有本机原生配置、运行与官方网关完整数据链 |
| macOS x64 / Intel | 已核对，选用 amd64-v1 | 已接入 | 后台、官方内核、真实系统凭据及官方原生账号页面 CI 通过 |
| Linux x64 | 已核对，选用 amd64-v1 | 已接入 | 后台、官方内核、真实 Secret Service 及官方 WebKitGTK 账号页面 CI 通过 |
| Linux ARM64 | 已核对 | 已接入 | 后台、官方内核、真实 Secret Service 及官方 WebKitGTK 账号页面 CI 通过 |
| Windows x64 | 已核对，选用 amd64-v1 | 已接入 | ACL、SQLite 锁、官方内核、真实系统凭据及官方原生账号页面 CI 通过 |
| Windows ARM64 | 已核对 | 已接入 | ACL、SQLite 锁、官方内核、真实系统凭据及官方原生账号页面 CI 通过 |

候选提交 `71f5bf3` 的运行 `50558227921` 六项任务全部成功，逐平台日志确认后台、真实内核传输、四项系统凭据检查、官方原生账号页面及离线包安装、升级、移除均通过。macOS/Linux 各 305 项 CI 后台测试，Windows 各 209 项。本机额外用例与合成探针另行计数，没有合并冒充某个平台的 CI 数量。完整日志为 `runtime/ci-rc-50558227921.log`。

## 官方资产及平台选择

[资产清单](../plugin/src/core-releases.mjs)保存六组平台、CPU、归档大小和摘要、解包后的大小与摘要。归档元数据已与[官方发布](https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.35)核对，下载后再次校验，解包摘要独立计算。Windows 使用 ZIP 和 `.exe`，macOS 与 Linux 使用 gzip。x64 统一选取 v1 指令集资产，避免隐含要求 AVX2。

`coreRelease()` 按当前进程的平台和架构选择记录。`verifyCoreExecutable` 只接受当前组合；`inspectCoreExecutable(path, {platform, arch})` 可以核对其他平台的文件，但不会执行它。未知平台或 CPU 不回退到别的构建。配置字段目前仍采用同一个固定版本的生成器，各平台需要分别通过真实 `-t` 检查。

## 私有目录与密钥

macOS 和 Linux 使用所有者、0700 目录及 0600 文件检查。Windows 使用固定的 PowerShell ACL 检查，拒绝重解析点和向其他普通用户开放的 DACL，接受当前用户、SYSTEM 和 Administrators。新目录在写入秘密前设置权限，已有目录不自动重设权限。管理员与同一受信用户的本机边界保持不变。

后台可用 `temporaryPrivateDirectory` 创建临时私有根目录，也可用 `createPrivateDirectory` 创建新目录，再经 `privateDirectory` 核对。配置 ID 拒绝 Windows 设备名，保证跨平台恢复时名称有效。PowerShell 路径作为环境数据传入固定脚本，不拼接为表达式。

`systemKeys()` 接口使用固定 Bun 1.4.2 的系统凭据 API。macOS、Linux 和 Windows 分别由系统密钥服务提供，Linux 需要可用的 Secret Service。依据为[固定 Bun 类型定义](https://github.com/oven-sh/bun/blob/bun-v1.4.2/packages/bun-types/bun.d.ts)与[Bun 密钥文档](https://bun.com/docs/runtime/secrets)。不使用该固定版本类型定义没有的持久化选项。系统凭据服务不可用时拒绝打开，不落回明文密钥文件。`macOSKeys` 保留为旧调用方的显式平台入口。

本机 macOS ARM64 已通过真实系统凭据的随机项创建、新进程重开、加密备份恢复及精确删除四项检查，官方 Web 与已安装原生账号页面也已通过真实 profile 凭据验收。2026-12-19 将 `test/system-keys-native.mjs` 加入六平台 CI 的独立步骤，普通后台测试继续使用替身。Linux 步骤在独立 D-Bus 会话中启动真实 GNOME Keyring Secret Service，并使用临时数据目录。其他平台使用 runner 的真实系统凭据服务。

提交 `85f2332` 的运行 `50498378730` 已整体成功，逐平台日志确认六个组合均通过上述四项真实凭据检查，包括 Windows x64 和 ARM64。日志保存在 `runtime/ci-system-credentials-50498378730.log`。该证据覆盖托管 runner 的凭据服务，实际用户会话中的锁屏、提示框与 Linux 不同 Secret Service 实现仍有环境差异。后续 `a797ba5` 的运行 `50502294797` 另通过六个平台的固定官方 GUI 资产、实际原生账号页面、正式 API 和真实凭据验收。

## 跨进程刷新持有者

刷新锁改用独立 SQLite 持有者数据库和长期 `BEGIN IMMEDIATE`，不再加载 Darwin FFI。每个句柄使用独立 UUID 文件，退出后由操作系统释放 SQLite 文件锁。恢复在配置写事务内尝试领取持有者数据库，活动持有者不被取消。Windows 删除标记前先关闭连接，避免删除仍打开的文件。

schema v5 升级会撤销旧格式的未完成刷新，schema v6 增加加密的 profile 级控制身份，schema v7 增加加密的账号绑定记录。升级会保留目录及出口。**升级前先关闭旧版宿主。** 旧 Darwin `.lock` 文件不删除或改写，新锁使用 `.owner.sqlite`。未知、损坏或无法核对的持有者数据库拒绝恢复，不按 PID 或文件年龄猜测归属。

schema v6 的控制身份由 profile 数据库通过 SQLite 即时事务唯一选出，跨后台句柄和独立进程保持一致。恢复备份到新 profile 时会删除复制来的控制身份，由新 profile 首次读取时生成新值。页面不将此身份写入 Magpie options。数据库、双进程和迁移测试已通过，产品宿主与页面已经接入，相关隔离证据见[页面配对](page-pairing.md)。

schema v7 的账号绑定数据使用 profile 密钥加密，身份摘要用于同一 profile 内防止重复记录。账号状态不进入公共 `view()`。恢复备份后绑定要求新鲜读回核对，未决保存不会自动重放。此表只保护插件自己的记录，不是 Management API 的写入锁或外部并发保证。

这只是订阅刷新的持有者锁。代理内核使用独立的[运行器与系统文件锁](core-runtime.md)，其验证结果见下文；刷新锁不能代替内核运行所有权。

## 测试矩阵

[CI 工作流](../.github/workflows/platforms.yml)为六种组合配置了明确的 runner 和 Bun 1.4.2 构建，使用固定 action SHA，并校对运行时架构。runner 标签已核对 [GitHub 官方说明](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)。

- POSIX 目标运行存储、恢复、解析、抓取、调度、配置、导入、运行器及平台测试。
- Windows 目标运行专门的 ACL、托管配置、加密恢复、进程终止恢复及调度争用测试，并运行导入器和运行器测试。
- 所有目标从固定官方地址获取当前平台资产，通过产品入口导入并选择，核对归档与可执行文件，再运行四组合成配置的 `-t` 和两轮原生运行器认证启停。该获取入口仅供显式 CI 使用，产品模块不会触发下载。
- 普通后台用例的凭据服务使用测试替身。独立真实凭据步骤只读写随机测试项，原生应用步骤使用全新配置和合成账号，不接触日常账号或真实订阅。

[已推送的 d24e155 原生 CI](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/49695540294)已成功完成，macOS、Windows 和 Linux 的 x64/ARM64 六项任务全部通过。ARM64 Mac 使用标准 `macos-26` 镜像，Intel Mac 使用 `macos-15-intel`。此前 `4aa66e8` 的 ARM64 Mac 任务及其单独重试均因 GitHub 托管运行器容量不足被取消，没有执行测试。切换官方 ARM64 镜像后保留全部测试及架构断言。原始失败与修正记录见开发进度。

后续[离线导入功能 61d5567 的六平台 CI](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/49697528496)也已全部通过。四个 macOS/Linux 任务各通过 114 项测试，两个 Windows 任务各通过 21 项测试，均包含导入器测试。每个平台均通过产品入口导入本机官方归档，再执行四组离线配置检查。本机另有 13 项导入单元测试、137 项联合回归及六份真实归档导入证据。

以上结果覆盖后台适配、离线导入与选择、固定内核配置检查。

后续[后台运行器 `cab2bb9` 的六平台 CI](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/49700874777)也已全部通过。四个 macOS/Linux 任务各通过 132 项后台测试，两个 Windows 任务各通过 39 项，均包含 18 项运行器测试。每个平台的官方内核均完成两轮认证启动、稳定端口拒绝、停止和整体关闭，确认停止后端口继续占用，关闭后端口与租约释放。本机另有 155 项联合回归证据。

后续[宿主适配](core-host-lifecycle.md)在本机增加 10 项测试，联合回归 165/165。固定源码的 macOS ARM64 产品入口、明确关闭、宿主替换、EndHosts 和宿主强制退出已有官方内核隔离证据。上游相关源码和模块文件摘要保持一致。[`f79590f` 的六平台 CI](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/49729257870)全部通过，四个 macOS/Linux 任务各通过 142 项后台测试，两个 Windows 任务各通过 49 项，均包含 23 项运行器和 5 项宿主适配测试。六个平台的原生内核配置、认证启停和宿主包装退出监听释放均通过。

稳定入口的 SOCKS5/HTTP 早期合成用例已在运行 `50184206986` 的六平台全部通过。后续真实官方内核传输发现并修复 HTTP 方法首字节重复问题，新增的三种入口和两种认证节点传输已纳入六平台原生步骤。控制身份、显式重连及页面已接入产品。真实系统凭据和六平台原生账号页面另有上述通过结果。整个 Magpie 主进程的全部异常退出路径、未知持有权自动恢复和公网真实模型请求没有全面验收，不能扩大现有结论。

默认代理与订阅自动命名将数据库升级至 schema 10。schema 8 增加自动命名标记，schema 9 保存加密的默认代理恢复记录，schema 10 保存解除后继续递增的操作代数。恢复备份不会自动改写本机默认代理，必须明确核对。旧源码不能打开新数据库。
