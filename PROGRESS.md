# 开发进度

## 2026-12-15 · v0.1.0

- 已核对 P0-G、P0-H 本地日志。前者每轮 160 个用例，加入写锁及中断核对后每轮 170 个用例，各跑三轮。两次都保留外部并发覆盖反例。
- 已将 P0-G/H 相关的 14 个文件提交到本地 `main`，提交 `1198879`。未推送。
- 已获准开始正式开发。第一批工作是插件骨架、订阅目录、出口快照和本地事务，按[实施计划](docs/v0.1.0-plan.md)推进。测试只用临时目录和合成数据。
- 当前尚无可安装版本。未授权安装到日常环境、连接真实订阅、写入真实账号或发布。

### P1 第一批 · 骨架与本地存储

- 新建 `plugin/` 私有开发包和只读说明页。默认入口不打开数据库、不注册网络服务、不启动内核。
- 在本机 Bun 1.4.2 实测 SQLite 即时写事务。选择 SQLite 保存目录和出口，敏感字段使用后台注入的 32 字节密钥加密。只在临时目录验证，真实系统密钥提供方待接入。
- 已实现订阅增删改、刷新代次与整版事务。旧请求不得覆盖新结果，地址变更会取消原有刷新。失败保留最近成功目录。删除前检查是否仍有未退役出口引用该来源。
- 已实现固定节点快照、显式替换、端口保留、出口认证信息和最多五条期望启用的出口。两个独立 Bun 进程争用第五个名额时只有一个成功。启用仅记录意图，未监听端口。
- 首轮 9 项通过后检查到事务失败可能遗留 `fetching`。增加回滚后的失败状态记录，保护更新的请求。后续补充密文调换拒绝、来源编辑冲突和删除后端口保留，共 13 项。

### 本地验证

在仓库根目录使用已缓存的工具链执行。运行日志位于 Git 忽略的 `runtime/`，下面保留结果以便换机器后查阅。

| 范围 | 最终结果 | 本地证据 |
| --- | --- | --- |
| P1 数据层与双进程 | 13/13，独立运行三轮，均无失败 | `p1-final-1.log` 至 `p1-final-3.log` |
| 固定 Magpie 源码的 Window 和 FileIn | 1/1，识别清单、标题、页面及权限 | `p1-manifest-final.log` |
| P0 控制通道与租约回归 | 23/23 | `p1-runtime-regression.log` |

```sh
.tools/bun-1.4.2/bun test ./test/profile.test.mjs
bash test/manifest.sh
.tools/bun-1.4.2/bun test ./spikes/p0/runtime/control.test.mjs ./spikes/p0/runtime/lease.test.mjs
```

### P1 第二批 · 配置托管、迁移和恢复

- 以现有 v1 数据和 13 项测试为基线。配置由后台指定私有根目录和稳定 ID，创建与重开分开。密钥提供方只用内存替身验证。备份拟使用加密一致性快照，只向新目录恢复。
- 刷新恢复将核实原持有者是否仍在运行，避免另一个进程打开时误取消。清理历史时保留当前目录、未退役出口引用和退役端口。

- 实现事务内 v1 → v2 迁移、刷新持有者锁和显式历史清理。首轮回归有 8 项在清理临时目录后关闭句柄时遇到 `ENOENT`。改为关闭时只释放描述符，由持有数据库写事务的恢复流程统一清理已释放的标记文件。日志见 `runtime/p1b-baseline.log` 和 `runtime/p1b-baseline-2.log`。
- 修正后基线 13/13 通过。增加后台显式创建、重开、密钥写后读回、加密备份和隔离恢复入口。macOS 适配器只计划通过内存替身测试，未调用系统钥匙串。备份暂设 64 MiB 的数据库大小上限，需原密钥才能恢复。
- 新增的 9 项隔离测试首次全部通过，见 `runtime/p1b-recovery-1.log`。随后调整首次创建顺序，先落空库再写密钥。密钥已保存但回执丢失时可用普通重开核验，未保存则拒绝重建。补测数据库丢失和其他写事务占用时的备份。


#### 2026-12-15 验证结果

| 范围 | 结果 | 本地日志，均在 `runtime/` |
| --- | --- | --- |
| 第一批基线与新增恢复测试 | 13 + 14 项，每轮 27/27，连续三轮通过 | `p1b-final-1.log` 至 `p1b-final-3.log` |
| 固定 Magpie 清单识别 | 1/1 | `p1b-manifest.log` |
| P0 控制与租约 | 23/23 | `p1b-runtime.log` |

```sh
.tools/bun-1.4.2/bun test ./test/profile.test.mjs ./test/recovery.test.mjs
bash test/manifest.sh
.tools/bun-1.4.2/bun test ./spikes/p0/runtime/control.test.mjs ./spikes/p0/runtime/lease.test.mjs
```

- [托管与恢复](plugin/src/managed.mjs) 使用后台指定的私有根目录和稳定配置 ID。首次创建由独占创建目录选出唯一写入者。`key.ref` 只存随机引用。重开和恢复不生成密钥。读取失败、密钥错误或数据库丢失时保留原现场。
- [升级](plugin/src/database.mjs) 在校验密钥后用一个事务迁移到 schema v2。模拟建索引失败，版本、列和状态都回滚。升级 v1 前需先停止旧宿主，旧版的 `fetching` 没有持有者记录，会标记中断。
- [刷新恢复](plugin/src/refresh.mjs) 每个存储句柄首次刷新时持有独立 Darwin 文件锁。重开或显式核对时跳过活动持有者。合成子进程被强制结束后只恢复一次，旧票据不可再用。运行中的进程若一直持锁且不退出，需要上层超时或显式发起新一轮刷新。
- `pruneHistory()` 显式清理无引用旧版，保留各来源当前版本、启用及停用出口引用的快照、退役端口。删除中途失败时整体回滚。逻辑删除不保证立即缩小 SQLite 文件。
- 备份采用 AES-256-GCM 整库加密，暂限数据库 64 MiB。恢复要有原密钥，只允许新目录。篡改、错误密钥、未来版本、外键损坏和历史节点密文损坏均已测。写锁持续占用时备份超时失败。恢复副本保留原端口、认证及启用意图，不启动监听。原库和副本不能同时用于运行出口。

### 后续工作

1. P2 首批先处理离线合成订阅的解析、分组引用、循环和整批拒绝，再接本地假服务的抓取、超时和重定向测试。当前只接收规范化 HTTP、SOCKS5 合成记录。尚未监听、转发或验证运行中切换。
2. 真实系统钥匙串、宿主配置 ID 映射、磁盘写满和物理断电均未验证。`macOSKeys` 只使用内存替身。若创建中断且密钥未保存，保留目录供核对，不能靠备份找回丢失的密钥。生产密钥和真实数据仍未接入。
3. P3 连接宿主页面和账号管理接口。P0-H 的管理写锁尚未接入正式后台，外部整表并发覆盖风险仍然存在。本轮没有操作真实账号、订阅、日常安装或系统代理，未提交或推送 P1 改动。

### 2026-12-15 · 提交与目录迁移

- 按用户要求，将 P1 两批实现、测试与文档一并提交，连同 P0-G/H 的 `1198879` 推送到 `origin/main`。目录迁移前先核对远端分支与本地 HEAD。
- 新的本地工作目录约定为 `~/Project/magpie-proxy-subscription`。`.cache/`、`.tools/`、`runtime/` 等本地文件随目录保留，不纳入提交。迁移核验记录保存在本机 `runtime/project-move.log`。

### 2026-12-15 · P2 第一批 · 离线订阅解析与分组校验

- 基于 `4c3d45b` 开始，原 27 项测试通过。新增[解析器](plugin/src/subscription.mjs)和[版本目录校验](plugin/src/catalog.mjs)，从 `publishSubscription` 进入已有刷新事务。仅使用合成输入和临时配置。具体字段、限制及返回值见[离线订阅导入](docs/v0.1.0-plan.md#离线订阅导入)。
- Bun 1.4.2 内置 YAML 在重复键样例中保留了后一个值。项目固定 `yaml@2.9.1` 并保留 npm 锁文件，在语法树转换前拒绝重复键、标签和别名。支持 YAML、JSON、URI 列表及其标准 Base64 包装。节点暂限 HTTP、SOCKS5，分组暂限 `select`。
- schema v3 将组图和解析器版本加密存入相应目录。备份和恢复会校验历史组图。用 `git archive 4c3d45b plugin` 导出的旧代码生成 v2 原库和备份，分别通过直接升级和恢复副本验证，刷新后原出口材料均未改变。
- 负例覆盖循环、歧义、无效凭据、重复身份、额外配置、过期请求、事务失败及密文调换。另测多来源隔离、5000 节点和 256 层组链。错误不回显输入，普通视图不返回连接参数。

| 验证范围 | 结果 | 日志位于 `runtime/` |
| --- | --- | --- |
| P1 与 P2 联合测试 | 连续三轮，每轮 41/41 | `p2-offline-final-1.log` 至 `p2-offline-final-3.log` |
| 独立目录按锁文件离线安装依赖后复跑 | 14/14 | `p2-clean.log` |
| 上一提交的原库和备份升级 | 两条路径通过 | `p2-compat.log` |
| 固定 Magpie 源码清单识别 | 1/1 | `p2-manifest.log` |
| P0 控制与租约 | 沙箱内 14 项回环监听失败，放行后 23/23 | `p2-runtime.log`、`p2-runtime-retry.log` |

从仓库根目录复跑。第一条命令仅在需要准备项目依赖时执行，最后一条需要允许临时回环监听。

```sh
npm ci --prefix plugin --ignore-scripts --no-audit --no-fund
BUN_INSTALL_AUTO=disable .tools/bun-1.4.2/bun test ./test/profile.test.mjs ./test/recovery.test.mjs ./test/subscription.test.mjs
bash test/manifest.sh
.tools/bun-1.4.2/bun test ./spikes/p0/runtime/control.test.mjs ./spikes/p0/runtime/lease.test.mjs
```

**下一步**用本地假服务接入显式抓取，先验证体积上限、超时、重定向每一跳的目的地限制、错误脱敏和慢请求过期。尚未接入真实订阅、分组出口、托管内核或账号写入。没有安装到日常 Magpie 或发布。

### 2026-12-16 · P2 第二批 · 显式订阅抓取

- 新增[受限抓取器](plugin/src/fetch.mjs)，接入 `store.refreshSource`。读取订阅地址与签发票据共用一个事务。网络等待不持有数据库写锁，成功复用既有解析及发布事务。失败、过期结果和来源编辑均保留现有快照。
- 本地探针发现 Bun 1.4.2 的 `fetch` 在传入 `proxy: false`、空值等选项时仍使用环境代理。改用本机验证过的 `node:https` 接口。正式测试在独立子进程设置 HTTP、HTTPS 和 ALL_PROXY 变量，代理服务收到零请求，本地 HTTPS 目标收到一次请求。
- 每一跳重新检查 DNS 结果，再固定已检查地址连接。保留原域名的 Host、SNI 及证书校验。首批支持 HTTPS 域名来源、最多三次同源重定向、4 MiB 正文、16 KiB 响应头和默认 15 秒总超时。拒绝混合 DNS、特殊地址、跨源跳转和压缩响应。详细范围见[显式订阅抓取](docs/v0.1.0-plan.md#显式订阅抓取)。
- 首轮 14 项中，超限流销毁连接时的中断事件抢先返回通用错误。改为先保存确定的失败结果，再销毁响应，避免覆盖 `RESPONSE_TOO_LARGE`。随后补齐环境代理、截断、头部超限、源编辑删除、事务原子性与选项校验，共 19 项抓取测试。

| 验证范围 | 结果 | 日志位于 `runtime/` |
| --- | --- | --- |
| P1、P2 和 P0 控制及租约联合回归 | 83/83，0 失败 | `p2-fetch-final.log` |
| 固定 Magpie 源码清单识别 | 1/1 | `p2-fetch-manifest.log` |
| 抓取首轮诊断 | 沙箱内监听失败。放行监听后 13/14，修正流销毁错误后 17/17，最终扩展至 19 项 | `p2-fetch-first.log`、`p2-fetch-local.log`、`p2-fetch-verified.log` |

抓取测试仅监听临时 127.0.0.1 端口，通过受信后台注入将合成地址映射到该服务。证书在临时目录生成，只作为测试请求的 CA。DNS、公私网拒绝、TLS 域名错误及不受信证书、重定向、流量上限、超时、取消和并发过期均有覆盖。

```sh
BUN_INSTALL_AUTO=disable .tools/bun-1.4.2/bun test ./test/profile.test.mjs ./test/recovery.test.mjs ./test/subscription.test.mjs ./test/fetch.test.mjs ./spikes/p0/runtime/control.test.mjs ./spikes/p0/runtime/lease.test.mjs
bash test/manifest.sh
```

尚未接入定时刷新、私网或 HTTP 来源授权、分组出口和托管内核。生产路径当前只尝试第一个已检查的 DNS 地址，未做多地址重试。真实订阅及真实 DNS 的端到端链路未验证。本批未操作真实账号、日常 Magpie、系统代理或系统信任，未提交或推送。

### 2026-12-16 · P2 提交与推送

- 按用户要求，将离线订阅解析及显式抓取的实现、测试和文档提交为 `aa70c85`，已推送至 `origin/main`。推送前 `git fetch origin` 核对本地与远端无分歧。推送成功后开始下一批定时刷新开发。

### 2026-12-16 · P2 第三批 · 可关闭的定时刷新

- 新增后台显式启动的[调度器](plugin/src/scheduler.mjs)和 `configureRefresh`。每来源计划默认关闭，间隔暂设 1 分钟至 7 天。schema v4 保存间隔、下次时间和定时尝试标记。设置采用来源代次检查，重新打开配置不会自行启动调度器。
- 在 SQLite 即时事务内选择并领取到期来源、捕获订阅地址、登记持有者。每句柄单批执行，单批最多十个任务。两个独立 Bun 进程争用一个到期来源，只有一个执行抓取。
- 手动刷新可取代定时任务。关闭计划撤销未提交的定时票据，跨进程的迟到结果被拒绝。同句柄可立即取消网络。停止调度器保留计划，关闭配置会停止它。定时器不阻止宿主退出。
- 成功或失败后，从结束时间再等待完整间隔。进程被 SIGKILL 后通过文件锁识别中断，保留下次时间，避免重复补跑。故障与解析失败保留最近成功的目录和固定出口。使用本地 HTTPS 服务验证定时任务复用已有抓取限制，并在超时后推迟重试。
- 16 项调度测试通过。备份恢复保留计划且不启动调度。另用 `git archive aa70c85 plugin` 导出的实际 v3 代码生成原库和备份，两条升级路径均保持既有目录、出口认证和默认关闭的计划。模拟迁移中索引冲突，新增列及版本整体回滚。

| 验证范围 | 结果 | 日志位于 `runtime/` |
| --- | --- | --- |
| P1、P2、调度及 P0 控制与租约联合回归 | 100/100，0 失败 | `p2-schedule-final.log` |
| 实际 v3 原库和备份升级 | 两条路径通过 | `p2-schedule-compat.log` |
| 固定 Magpie 源码清单识别 | 1/1 | `p2-schedule-manifest.log` |
| 调度首轮与补测 | 15/15，补慢请求结束计时后 16/16 | `p2-schedule-first.log`、`p2-schedule-second.log` |

```sh
BUN_INSTALL_AUTO=disable .tools/bun-1.4.2/bun test ./test/profile.test.mjs ./test/recovery.test.mjs ./test/subscription.test.mjs ./test/fetch.test.mjs ./test/scheduler.test.mjs ./spikes/p0/runtime/control.test.mjs ./spikes/p0/runtime/lease.test.mjs
bash test/manifest.sh
```

后台调用和限制见[定时订阅刷新](docs/v0.1.0-plan.md#定时订阅刷新)。来源计划与调度器启动尚未接入页面或真实宿主。时间调整会影响到期判断，原配置和恢复副本不能同时启用。下一批可推进固定节点的内核配置生成与离线校验，再接明确安装和运行的验证门禁。本批仅用临时配置和合成服务，新增调度改动尚未提交或推送。

### 2026-12-16 · P2 第四批 · 固定节点配置生成与离线校验

- 新增[连接字段校验](plugin/src/connection.mjs)，由订阅导入和快照消费共用，保持原有节点规范化规则。新增[配置生成器](plugin/src/core-config.mjs)与 `store.prepareCoreConfig`，只从当前出口代次的冻结节点生成一条固定出站和明确的匹配规则。刷新、来源改址和重开不会改变原快照的配置。
- 内核内部端口与出口保留端口分开检查，内部认证不允许复用出口认证。配置不用订阅或出口名称，不合并任意订阅配置、分组或规则。关闭额外监听、控制器、DNS 服务、TUN、NTP、嗅探、外部资源更新和持久选择。生成的配置与计划只留后台，普通视图不增加敏感字段。
- 新增[离线校验器](plugin/src/core-check.mjs)和显式 `coreBackend()` 入口。默认仅接受校验过大小和 SHA-256 的固定官方 v1.19.35 macOS ARM64 文件，使用临时私有目录、环境白名单及 `-t`。每次五秒，诊断输出合计最多 16 KiB，退出后清理。错误不携带底层诊断或配置内容。
- 16 项配置与校验器测试通过，覆盖旧快照保持、显式替换、端口及认证冲突、密文损坏、未知/歧义字段、不可变计划、环境隔离、失败、输出超限、取消、超时、执行失败和同大小坏二进制拒绝。产品代码不导入 `spikes/` 或本地缓存。
- 使用已经缓存的固定官方二进制，在沙箱内运行[显式离线集成脚本](test/core-offline.mjs)。HTTP 无认证、HTTP 认证、SOCKS5 IPv6、SOCKS5 认证四组合成配置均通过。每次执行前重新核对官方二进制摘要。未重复下载、安装或启用代理转发。

| 验证范围 | 结果 | 日志位于 `runtime/` |
| --- | --- | --- |
| P1、P2、调度、配置及 P0 控制与租约联合回归 | 116/116，0 失败 | `p2-config-final.log` |
| 显式后台入口补充后定向回归 | 16/16 | `p2-config-entry.log` |
| 固定官方内核离线配置检查 | 4/4 | `p2-config-official.log` |
| 固定 Magpie 源码清单识别 | 1/1 | `p2-config-manifest.log` |

```sh
BUN_INSTALL_AUTO=disable .tools/bun-1.4.2/bun test ./test/profile.test.mjs ./test/recovery.test.mjs ./test/subscription.test.mjs ./test/fetch.test.mjs ./test/scheduler.test.mjs ./test/core-config.test.mjs ./spikes/p0/runtime/control.test.mjs ./spikes/p0/runtime/lease.test.mjs
bash test/manifest.sh
# 显式使用已经存在且摘要匹配的官方文件，不会自动获取。
.tools/bun-1.4.2/bun test/core-offline.mjs "$PWD/spikes/p0/real-core/.cache/mihomo-v1.19.35"
```

后台调用和限制见[固定节点配置与离线校验](docs/v0.1.0-plan.md#固定节点配置与离线校验)。本批只验证生成内容和解析结果，未分配端口、安装内核、启动实际出口或验证转发。下一批可实现官方归档的受控离线导入与不可变安装，再继续运行实例所有权和端口门禁。调度及本批新增改动均尚未提交或推送。

### 2026-12-16 · 平台范围扩展

- 用户明确要求 Windows、Linux 和 Intel Mac。当前版本仍为 Mihomo v1.19.35，目标覆盖三种系统的 x64、ARM64 六个组合。范围与门禁见[平台支持](docs/platform-support.md)。
- 通过 GitHub 发布 API 核对六份官方归档的名称、大小和 SHA-256，下载到忽略的 `runtime/platform-cores/`，核对后计算解包文件的大小与摘要。新增[平台资产清单](plugin/src/core-releases.mjs)，按平台及架构选择，未知组合拒绝。没有执行 Windows 或 Linux 二进制。
- 新增[文件权限适配](plugin/src/filesystem.mjs)。POSIX 检查所有者与权限，Windows 检查原生 DACL 和重解析点，新目录显式保护。新 `systemKeys` 接口覆盖系统凭据 API，保留 `macOSKeys` 旧入口。测试仅用内存替身，不操作真实系统凭据。
- 刷新持有者改为独立 SQLite 数据库长期写事务，消除 Darwin FFI。schema v5 撤销升级前的未完成票据，保留旧标记文件。必须停旧宿主升级。补测活动持有者、子进程强制退出、损坏标记拒绝、旧票据迁移和计划争用。
- 新增[六平台 CI](.github/workflows/platforms.yml)，固定 Bun 和 action SHA。原生平台在 CI 中核对自己的归档与二进制并跑四组离线配置。工作流尚未提交或触发，不能据矩阵声明已完成 Windows/Linux 原生验证。

| 验证范围 | 结果 | 日志位于 `runtime/` |
| --- | --- | --- |
| 本机联合回归 | 121/121，0 失败 | `platform-final.log` |
| 补齐迁移及损坏标记的平台定向测试 | 7/7 | `platform-compat.log` |
| 六个平台归档与二进制摘要 | 六份全部一致 | `platform-assets.log`、`platform-inspection.log` |
| ARM Mac 官方内核离线配置 | 4/4 | `platform-arm-offline.log` |
| Intel 官方内核经 Rosetta 离线配置 | 4/4 | `platform-intel-offline.log` |
| 固定 Magpie 清单识别 | 1/1 | `platform-manifest.log` |

本机 Docker 客户端存在但 daemon 未运行，没有可用的 Windows/Linux 原生执行环境。因此这些平台的 ACL、凭据服务、原生配置和宿主行为仍待 CI 或测试机验证。Rosetta 只验证 Intel 内核的离线解析，不等于 Intel 原生后台和宿主已验收。所有新增改动仍在工作区，未提交或推送。

### 2026-12-16 · 提交、推送与原生 CI 修正

- 按用户要求将调度、配置生成、离线校验和六平台适配提交为 `98b7a29` 并推送至 `origin/main`。后续只将 CI 回归探针及 Windows 修正分别提交并推送为 `1d3b208`、`77201de`、`4aa66e8`，下一轮导入功能保持独立工作区改动。
- 首轮 CI 的 Windows 两种架构在 ACL 调用失败。空目录 PowerShell 探针通过，换用直接 .NET ACL 调用后产品权限检查通过，未放宽 ACL 条件。
- 接着发现 Windows 托管配置测试超过 Bun 默认五秒时限，清理影响了仍在执行的测试。Windows 测试时限调整到 120 秒。持有者夹具改为由活动回调保留存储句柄，避免等待期间资源被回收。
- 刷新锁自检不再对已持有的 SQLite 文件使用外部描述符打开后关闭，补上同进程自检再由独立进程核对的回归。该新增反例在原 Darwin 版本没有复现失败，修正用于避免依赖平台描述符关闭行为，不把这一点单独认定为 Windows 失败的根因。
- 回归运行见 `runtime/windows-lock-fix-local.log`，38/38。本机另保留诊断日志，原始 CI 历史失败继续保留，未用后续成功覆盖其记录。

### 2026-12-16 · P2 第五批 · 官方归档离线导入与选择

- 新增[受限归档解包](plugin/src/core-archive.mjs)和[独立内核注册表](plugin/src/core-install.mjs)。先核对官方归档大小和 SHA-256，再检查 gzip/单文件 ZIP 的结构、CRC、精确展开大小及二进制摘要。归档条目名不参与目标路径生成。产品实现使用 Bun 内置 SQLite 与 Node zlib，不调用系统解包工具。
- 通过 `coreBackend()` 显式打开后台指定的私有根目录，导入后保留按版本、平台、架构和完整摘要命名的不可覆盖目录。导入不启用，不启动内核。启用只允许当前平台，使用预览代次防止旧请求覆盖新选择；使用前重新校验已登记文件。
- 两个独立进程同时导入同一合成资产，只有一个新发布，只有一个以旧预览进行的启用成功。坏包、损坏目录、失败改选和过期预览均保留旧选择。模拟目录已发布但注册表插入失败，后续显式导入核对后登记，未知文件不删除或覆盖。
- 正式清单仍只有 v1.19.35。测试的第二个版本是合成夹具，只证明选择事务与失败回滚机制。离线导入不涉及真实 Magpie 安装或代理转发。

| 验证范围 | 结果 | 日志位于 `runtime/` |
| --- | --- | --- |
| 导入与受限解包单元、双进程测试 | 11/11，含未知注册表保护 | `core-import-final-unit.log` |
| 本机最终联合回归 | 135/135，0 失败 | `core-import-final.log` |
| 六份官方归档的产品导入 | 6/6，本机激活选择后额外通过离线配置检查 | `core-import-official.log` |
| 仅解包与二进制摘要 | 六个平台全部通过 | `core-import-decode.log` |

调用方式和限制见[离线导入说明](docs/core-offline-import.md)。六平台原生入口已在工作区改为使用产品导入器，再执行四组离线配置检查，这一入口修改尚未推送。注册表与目录发布通过后续核对处理进程中断，不承诺尚未验证的磁盘写满或断电恢复。当前没有在线获取、卸载或运行中切换。

```sh
.tools/bun-1.4.2/bun test ./test/core-install.test.mjs
.tools/bun-1.4.2/bun test/core-import-offline.mjs "$PWD/runtime/platform-cores"
```

#### 本轮结束时的 CI 状态

[原生基线 CI](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/49690177560)中的 Windows x64/ARM64、Linux x64/ARM64 和 Intel Mac 均通过。Mac ARM64 首轮与单独重试均在等待约十五分钟后被取消，GitHub 注释明确说明托管 ARM64 运行器容量不足，多次分配均未成功。两次都没有执行步骤，整轮结果为失败。诊断保存在 `runtime/platform-ci-arm64-capacity.json` 和 `runtime/platform-ci-arm64-capacity-retry.json`，首轮任务结果保存在 `runtime/platform-ci-attempt1.json`。该平台已有前轮原生 CI 及本机最终 135 项回归证据。本轮新导入功能及相关 CI 入口修改尚未提交或推送。

#### ARM64 运行器调整

核对 GitHub 官方 `actions/runner-images` 清单后，将 ARM64 任务从 `macos-15` 切到标准 `macos-26` 镜像，保留 Bun 1.4.2、固定内核资产、架构断言和全部原有测试。仅提交这一行 CI 调整为 `d24e155` 并推送至 `origin/main`，离线导入功能保持未提交。[新一轮原生基线 CI](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/49695540294)已成功完成，macOS、Windows 和 Linux 的 x64/ARM64 六项任务全部通过。最终结果保存在 `runtime/platform-ci-macos26-result.json`，ARM64 Mac 原生日志保存在 `runtime/platform-ci-macos26-arm64.raw.log`。当前 macOS ARM64 的 CI 镜像为 macOS 26，Intel 镜像仍为 macOS 15。工作区新增离线导入器尚未进入这次原生基线验证。

### 2026-12-16 · 离线导入复核与提交准备

- 基于已通过六平台基线的 `d24e155` 复核离线导入实现。新增两项测试先复现问题，再修正注册表初始化及当前选择校验。带其他应用标识的空 SQLite 文件保持原样，损坏的当前选择记录不能返回外平台的内核路径。
- Windows CI 增加导入器单元测试。双进程夹具使用 90 秒进程上限及 120 秒测试上限，保留原有争用和旧预览拒绝断言。
- 本机导入单元测试 13/13，联合回归 137/137，固定宿主清单测试 1/1。六份真实官方归档均通过产品导入，本机选择的内核额外通过离线配置校验。日志为 `runtime/core-import-review-unit.log`、`runtime/core-import-review-full.log`、`runtime/core-import-review-manifest.log` 和 `runtime/core-import-review-official.log`。
- 本轮将离线导入实现、测试、CI 入口及说明作为同一批提交推送，随后独立核对六平台结果。尚未接入页面、真实宿主安装、出口监听或代理转发，未操作真实订阅或账号。

#### 离线导入原生验证完成

实现和测试已提交为 `61d5567` 并推送至 `origin/main`。[本轮 CI](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/49697528496)六项任务全部成功。四个 macOS/Linux 任务各通过 114 项测试，两个 Windows 任务各通过 21 项测试，均包含 13 项导入器测试。六个平台都通过产品入口导入自己的官方归档，在临时注册表显式选择后再通过四组离线配置校验。完整日志保存在 `runtime/core-import-ci-all.log`，最终任务状态保存在 `runtime/core-import-ci-result.json`。

本轮完成后台离线导入与选择，不自动获取、不启动真实出口。后续运行器仍需实现并验证进程所有权、端口持有、失败清理和退出恢复，再接宿主与页面。当前正式内核版本仍只有 v1.19.35，磁盘写满与物理断电、真实凭据服务、宿主安装映射和代理转发均未验收。

### 2026-12-16 · P2 第六批 · 后台运行器与端口占用

- 新增[后台运行器](plugin/src/core-runtime.mjs)和[运行租约](plugin/src/runtime-owner.mjs)。默认加载和打开不占锁、不监听、不启动程序。后台显式启动前核对出口代次和启用状态，独占稳定回环端口，使用现有配置校验与已登记内核。每出口独立工作目录和进程，最多五条期望启用的出口共享程序。
- 本批稳定监听只关闭连接，不发送代理请求。内部随机端口与认证不复用出口认证，SOCKS 握手不发送 CONNECT。运行状态、节点健康和真实转发继续分开。
- 停止等待自有进程结束后清理，稳定端口保留到运行器整体关闭。启动失败、输出超限、过期配置、运行中禁用和进程退出都保留拒绝入口。只通过已持有子进程句柄停止，不猜 PID、不处理端口冲突的其他进程。
- 跨平台使用保守目录租约。正常关闭释放，异常宿主退出后保留现场并拒绝新实例。尚未实现可继承到真实内核的跨平台锁、自动恢复或遗留进程清理，不能按本批结果宣称宿主崩溃恢复已经完成。
- 首轮 14 项测试有一项发现停机退出事件覆盖原错误码。修正状态转换后扩展到 18 项，包括五出口、独立进程持锁与崩溃后拒绝接管、强制停止及启动中关闭。最终本机联合回归 155/155，宿主清单测试 1/1，六份真实归档导入和 ARM64 官方内核的两轮认证启停通过。
- 日志分别保存在 `runtime/core-runtime-first.log`、`runtime/core-runtime-second.log`、`runtime/core-runtime-full.log`、`runtime/core-runtime-manifest.log` 和 `runtime/core-runtime-official.log`。六平台 CI 新增运行器单元与官方内核生命周期入口，提交推送后独立核对。
- 本批未操作真实订阅、账号、日常 Magpie、系统代理或 TUN。实际宿主集成、稳定入口转发、切换和异常退出恢复仍待后续实现与验收。

#### 后台运行器六平台验证完成

实现和测试已提交为 `cab2bb9` 并推送至 `origin/main`。[本轮 CI](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/49700874777)六项任务全部成功，已逐项核对任务状态和实际日志：

| 平台 | 后台测试 | 其中运行器测试 | 官方内核验证 |
| --- | --- | --- | --- |
| macOS ARM64、macOS x64、Linux ARM64、Linux x64 | 各 132/132，0 失败 | 各 18/18 | 各通过归档导入、4 组离线配置和两轮认证启停 |
| Windows ARM64、Windows x64 | 各 39/39，0 失败 | 各 18/18 | 各通过归档导入、4 组离线配置和两轮认证启停 |

每个平台的原生生命周期检查均确认稳定端口拒绝连接、停止后继续占用端口、临时配置清理，以及整体关闭后端口和租约释放。最终状态、完整日志和核对摘要分别保存在 `runtime/core-runtime-ci-result.json`、`runtime/core-runtime-ci-all.log` 和 `runtime/core-runtime-ci-summary.json`。

本批后台运行器验证已完成。下一批先接固定 Magpie 宿主的生命周期与所有权：验证正常关闭、宿主替换和异常退出下的自有进程清理及新实例拒绝接管，再推进稳定入口转发与切换。当前目录租约仍不支持异常退出自动恢复，六平台后台测试不代表真实宿主、账号绑定或代理转发已经验收。

### 2026-12-16 · P2 第七批 · 宿主入口与退出适配

- 固定源码的加载器会把每个导出函数都当作插件入口，原 `openProfile` 等后台函数会被误调用。入口改为原版支持的默认 `{ server }` 对象，后台命名接口继续可导入。实际 stock 加载已验证，初始化仍不创建配置、访问系统凭据或启动内核。
- 新增后台显式 `attachHostRuntime`，明确关闭时等待正常清理后移除自己的退出监听；宿主直接退出时同步中断，只取消自有检查、终止已持有的内核句柄，保留租约和未确认清理完成的目录。不改写 `process.exit`，不读取宿主 stdin，不增加共享信号处理器。
- 新增终止性 `runtime.interrupt()`。启动或关闭期间中断，不允许稍后发布运行状态或释放租约；中断后的正常关闭也拒绝释放。独立无关进程保持运行。
- 新增 `test/host-lifecycle.sh`，以 Go overlay 向固定源码增加集成测试。测试适配器位于 `test/host-fixture`，使用产品注册表、配置生成与校验、运行器、退出适配和现有官方内核；测试 HTTP 与 PID 观察入口不属于产品页面 API。

| 验证范围 | 结果 | 日志位于 `runtime/` |
| --- | --- | --- |
| 后台及 P0 控制、租约联合回归 | 165/165，0 失败，含 23 项运行器和 5 项宿主适配测试 | `host-lifecycle-final.log` |
| 固定 stock 产品入口与生命周期 | macOS ARM64，入口加载及明确关闭后替换、运行中 options replacement、宿主强杀、EndHosts 全通过 | `host-lifecycle-stock-final.log` |
| 六份已有官方归档导入、本机内核与宿主包装认证启停 | 6/6 导入，本机配置及两轮启停通过，明确关闭后退出监听已移除 | `host-lifecycle-official-final.log` |
| 固定宿主清单 | 1/1 | `host-lifecycle-manifest.log` |

stock 正常关闭分支确认内核退出、租约释放、新宿主默认空状态、明确启动后再次运行。其他三条路径确认旧内核结束、端口释放、原租约字节不变；替换宿主明确启动返回 `RUNTIME_OWNER_UNAVAILABLE`。EndHosts 单独运行，之后 Warm 仍拒绝。宿主、进程树与模块共 455 个文件在测试前后摘要相同，未修改上游源码或旧 P0 证据。

首轮沙箱内运行器测试因禁止回环监听而失败，另有旧测试仍按函数调用默认导出的失败；调整到实际支持的入口调用并在允许本地监听的环境复测后通过。后续完整联合回归也已通过。stock 日志包含原版自己的环境诊断，仅保存在忽略的本地 `runtime/`，不随提交上传。

最终复核另将关闭请求改为立即关闭操作入口，并在同一轮生命周期测试中断言清理期间新的启停均被拒绝。最终联合回归 165/165、stock 全部路径及官方内核验证均再次通过。

六平台 CI 已加入本轮中断与宿主适配测试，提交推送后独立核对。当前仍无页面控制服务、代理转发或自动恢复；其他平台实际宿主与整个 Magpie 主进程异常退出尚未验证。接口、设计选择与调用边界见[宿主生命周期适配](docs/core-host-lifecycle.md)。

#### 宿主适配六平台后台验证完成

实现与测试已提交为 `f79590f` 并推送。[本轮 CI](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/49729257870)六项任务全部成功。逐项核对实际日志，四个 macOS/Linux 任务各通过 142 项后台测试，两个 Windows 任务各通过 49 项，均包含 23 项运行器测试和 5 项宿主适配测试。六个平台还通过官方内核四组离线配置、两轮认证启停和宿主包装的退出监听释放检查。最终任务状态、完整日志与结构化摘要保存在 `runtime/host-lifecycle-ci-result.json`、`runtime/host-lifecycle-ci-all.log` 和 `runtime/host-lifecycle-ci-summary.json`。

本轮完成后台宿主退出适配与固定源码的本机集成验证。六平台后台与原生内核测试没有扩大为六平台实际 Magpie 宿主集成；未确认清理的租约继续保留，不提供自动删除或接管。稳定入口转发、运行中切换、页面及账号集成继续作为后续工作。

### 2026-12-16 · 项目采用 MIT 许可证

按项目所有者要求添加根目录 [LICENSE](LICENSE)，版权署名为 `Copyright (c) 2026 FelixAn`。插件清单和锁文件的项目条目同步标记为 `MIT`，README、设计说明和验收矩阵不再声明项目许可待定。第三方依赖与单独管理的内核保留各自许可；本次没有修改依赖许可、开放 npm 发布或发布可用版本。

接下来先完成稳定入口的实际转发与本地合成链路验证，覆盖认证、故障拒绝和多出口隔离，再实现运行中切换与失败保留旧快照。之后接入页面控制鉴权、订阅与出口操作，以及合成账号的 Management API 关联、读回和解绑。正式发布前仍需补齐真实凭据服务、多平台实际宿主、发布版本映射、升级卸载及第三方分发说明。

### 2026-12-16 · 稳定入口代理转发（本机验证完成）

- 在运行器成功验证内部 Mihomo SOCKS 认证后启用稳定入口，仅开放带出口凭据的 SOCKS5 与 HTTP 请求。入口验证外部认证后以随机内部认证连接本地 `mixed-port`，不向页面暴露凭据或内部端口。
- 停止、运行失效和宿主中断时撤销入口凭据并断开活动连接。隧道关闭会销毁配对的上游 socket。未认证请求在本地拒绝，不发起目标连接。
- 新增 SOCKS5/HTTP 合成转发测试，并将测试加入 macOS、Linux、Windows 六平台工作流。同步更新运行状态、原生运行器及宿主集成断言。
- 聚焦代理入口与运行器测试 27/27 通过；平台代理工作流覆盖的 11 个测试文件回归 146/146 通过。另将四项代理入口测试独立重复五轮，20/20 通过。
- `bash test/host-lifecycle.sh` 通过固定源码的产品入口、明确关闭、运行中替换、宿主强制结束及 EndHosts 验证；上游宿主、进程树和模块 455 个文件摘要一致。六份已有官方归档均通过导入，本机 ARM64 官方内核通过配置检查、两轮启停和未认证入口拒绝。清单测试 1/1 通过。
- JavaScript 语法、工作流 YAML、`git diff --check` 和固定宿主清单均通过。日志保存在 `runtime/proxy-ingress-full-regression.log`、`runtime/proxy-ingress-native-final.log`、`runtime/host-lifecycle-final.log`、`runtime/proxy-ingress-manifest-final.log` 和 `runtime/proxy-ingress-repeat-*.log`。
- 前序沙箱外审批超时发生于自动审批复核阶段，测试命令没有启动。获准在本机回环接口测试后，旧日志 `runtime/proxy-ingress-unit-4.log` 中两项 HTTP 用例曾触发 3 秒读取超时；本轮聚焦测试、完整回归及五轮重复均未复现，尚不能把那次瞬时超时归因于单一代码缺陷。六平台工作流尚未对本批提交运行。真实目标连通、多出口隔离、运行中切换、页面和账号接入均未验收。本批改动仍未提交或推送。


### 2026-12-17 · 稳定入口与运行中快照切换

- 完成稳定本机入口的 SOCKS5 与 HTTP 认证转发，校验外部出口凭据后使用随机内核凭据，停止或失效时撤销入口并断开活动连接。
- 新增 `switchSnapshot(exitId, generation, selectedSnapshot)`。候选快照在旧内核仍运行时先执行离线配置检查；检查成功后短暂停止旧进程，以原稳定端口启动候选。内核认证就绪后才提交快照并递增代次。候选启动失败时仍保留原快照并尝试重启。回滚也失败时入口保持拒绝，原快照仍保存。
- 切换期间并发切换及普通启停被拒绝；明确关闭会取消检查并等待切换收尾。旧连接在停止旧内核时关闭，新连接在切换间隙会被拒绝。
- 针对首次宿主包装层未转发切换方法、并发任务覆盖和旧快照被过早替换等问题完成修复，新增候选失败、回滚失败、关闭竞态与并发拒绝测试。
- 本机工作流覆盖的 11 个测试文件回归 151/151；运行器与宿主包装聚焦测试 33/33；五项切换与回滚用例再重复三轮，15/15 通过。六份已缓存官方归档导入全部通过，本机 ARM64 官方内核通过配置检查、认证启动、一次实时快照切换、未认证请求拒绝、停止和关闭。
- 此次验证使用合成订阅、合成目标及本地回环。没有验证真实代理节点连通、目标业务流量、多出口并行隔离或六平台 CI。本批尚未提交或推送。

日志保存在 `runtime/snapshot-switch-full-v3.log`、`runtime/snapshot-switch-native-v2.log`、`runtime/snapshot-switch-host-lifecycle.log` 和 `runtime/snapshot-switch-repeat-*.log`。

### 2026-12-17 · P3 本机只读控制通道组件

- 按 P3 顺序先实现控制 token 保护的本机只读状态服务，固定绑定 `127.0.0.1` 临时端口，只开放 `GET /v1/state`。逐字段投影来源、节点、分组、出口与运行状态，排除订阅 URL、节点连接、出口认证、PID 和底层诊断。
- 默认严格拒绝 opaque-origin CORS。仅在调用方明确启用时允许 `Origin: null` 固定 GET 预检，业务响应仍要求 bearer token；`Host` 与非空浏览器来源分别检查。错误只返回固定码。
- 服务通过 `coreBackend()` 显式导入，不在模块加载时监听，不接入默认宿主或页面；本轮没有实现写路由、Management API 转发或账号操作。
- 本机合成服务测试 8/8 通过，涵盖响应体积上限；12 个平台工作流测试文件联合回归 159/159。
- P0 已记录的双页面首次 token 竞争、真实页面首次引导与 native 重连仍未解决。页面/宿主集成及浏览器端到端测试尚未进行，不能据本组件声明页面控制通道已上线。

测试日志位于 `runtime/control-service-first.log`、`runtime/control-service-focused.log` 和 `runtime/control-service-full-final.log`。

#### 2026-12-17 · P3 身份与 native 重连复核

- schema v6 新增加密 `control_identity`。`store.controlToken()` 在 SQLite 即时写事务内选举 profile 唯一身份，已由两个独立 Bun 进程同时读取验证为同一 token。恢复到新 profile 会清除源 profile 的身份，避免克隆控制凭据。
- `startProfileControlService()` 只从 profile 后台身份取得 token。页面不应将控制 token 写入 Magpie options；页面接线时必须只读宿主 bootstrap 配置，禁止把旧 options 快照整体写回。
- 更新 schema 迁移回归，使其核对 v6 和 `control_identity` 表。首次联合回归因旧断言仍期望 v5 而有 1 项失败；修改断言后，工作流的 12 个后台测试文件 **161/161 通过**，日志为 `runtime/p3-control-regression-final.log`。
- 使用已授权的本机回环测试权限复跑 native WKWebView 探针，`P0_NATIVE_PASS`，Go 包 exit 0。显式重连经真实 parent/SDK 再次读取 options，计数为 3 次读取、1 次写入，主窗口未重载且未重复启停。日志为 `runtime/p3-native-reconnect-repeat.log`。构建包含 macOS 链接器版本警告，不影响探针通过。
- **P0 尚未闭环。** 当前探针仍是 fixture，其 token 仍以页面级 options 初始化；新 profile 身份未接到 Magpie 产品宿主和页面。双页面旧 options 快照仍可能覆盖其他配置，native 宿主重启后的正式恢复也未验证。下一批先接通受信 profile 映射、后台 bootstrap 服务和只读页面握手，再用真实双页面与宿主重启探针验收。

相关方案见[实施计划 P3](docs/v0.1.0-plan.md#p3-页面和账号集成)、[P0-C 竞争结论](docs/p0-c-findings.md)和[P0-E native 证据](docs/p0-e-findings.md)。本批未提交或推送。

### 2026-12-17 · P3 下一轮 · Magpie 稳定 profile 映射与引导安全边界

- 新增 `createMagpieProfileManager()`，以固定 Magpie 插件宿主的 settings directory 为根，在其下映射唯一 `default` profile。依据固定上游 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`，宿主 Bun 进程在 Magpie settings directory 启动；传给插件的 `input.directory` 则代表当前 workspace，不用于持久 profile 身份。
- 同一个宿主内的重复打开共用单一 Promise/store。多个宿主进程通过 profile 初始化锁选举唯一初始化者，等待者只在锁释放后打开已完成 profile。新增 `profile.ready` 完成标记；旧版已有 profile 仅在成功验证密钥和数据库后补标记。异常中断留下的锁不自动清理或接管。恢复 profile 时在数据库与 key reference 发布后重建此标记。
- 新增三个映射、同宿主重复初始化、两个独立 manager 并发首次初始化测试。首次测试失败定位为测试 provider 使用了 Node `Buffer.slice()` 共享内存视图，导致密钥清零同时清空测试副本；修正测试为独立复制，产品 provider 行为未变。
- Magpie 固定 bridge 暴露的页面 API 包括 options、read、visibility 等，没有页面专属秘密 bootstrap 调用。`Origin: null`、opaque origin 与 loopback `Host` 检查不能证明请求来自本插件 iframe。当前不能安全地新增匿名 token bootstrap 路由，不能将 profile token 返回给仅凭这些 HTTP 头的请求。

| 验证范围 | 结果 | 日志 |
| --- | --- | --- |
| Magpie profile manager 与托管恢复聚焦测试 | 17/17 通过 | `runtime/magpie-profile-focused.log` |
| 六平台工作流中的 12 个后台测试文件加 profile manager | 164/164 通过 | `runtime/magpie-profile-regression.log` |
| `git diff --check` | 通过 | 本机检查 |

稳定映射和 profile 首次初始化门闩已实现，但尚未接入页面服务，未验证真实产品双页面或 native 产品重连。固定 bridge 缺少只对当前插件 iframe 开放的受信 bootstrap 能力。处置结论是产品页面不调用 `magpie.options.set`，运行身份、用户设置和运行态统一保存到 profile 数据库。这样不要求 Magpie 为本插件新增 options 合并语义，但不改变其整对象替换行为。产品页面在上游引导能力补齐前暂不接入。详见下方 P0 页面竞争处置。

### 2026-12-17 · P0 页面竞争处置

- 对照固定 Magpie 源码和真实双页面探针，确认冲突发生于同一插件的两个独立页面实例。锁内重读会保留其他插件条目，但 `options.set` 会替换本插件整个 options 对象，旧快照可能覆盖该插件的兄弟字段。每窗口复用一个 iframe、`keepAlive` 和桌面应用单实例都不能约束其他窗口。
- 安全的产品策略是在页面接入后完全不写 Magpie options。profile 数据库是运行身份、状态和用户设置的唯一写入来源。该策略避免本插件生成 options 旧快照竞争，但不为上游 API 增加合并、CAS 或全局单实例能力。
- 现有 bridge 无可信页面专属秘密引导 API。`Origin: null`、opaque origin、loopback `Host` 和公开的 `magpie.service` 路由不能证明本机服务请求来自当前插件页面，因此不实现匿名 token bootstrap。已有 native 显式重连仅验证 fixture，不记作产品通过。
- P0 调查和架构决策在当前限制内收敛。P0 产品验收仍未通过，管理页面暂不接入。重新启动页面集成需先具备 web/native 共享的受信 iframe bootstrap，再通过双窗口共享 profile、旧页面显式重连和 native 宿主重启恢复测试。仅限制单个 Magpie 窗口中的页面实例不能替代此条件。
- 更新实施计划、设计提案、P0 记录和验收矩阵以固定此范围。代码没有变化。本轮是文档与固定源码核对，未重跑产品测试；沿用 profile manager 17/17 聚焦和 164/164 联合回归作为先前后台实现证据，不扩大为页面集成验收。

### 2026-12-17 · P3 合成后台来源刷新代次保护

- 按用户要求不接入产品页面，也不写入 Magpie options。账号保存适配器继续暂缓，因为固定源码探针确认公开 GET DTO 不能排除部分隐藏持久状态，Claude 的 `egress` 又是动态健康观察；仅用合成存储真值构造 save 请求无法证明正式 DTO 可逆。
- `store.refreshSource()` 现在要求调用方提交最近读取的来源 `generation`。后台在签发刷新票据和读取加密 URL 的同一 SQLite 即时写事务中核对代次，过期页面/后台调用返回 `STALE_SOURCE`，不会启动网络请求。调度器和测试用的内部票据路径保持原行为。
- 新增双句柄合成测试，先由另一个 profile 句柄更新来源，再验证旧代次调用零次 fetch、来源保持 idle。定向抓取测试 21/21 通过。
- 更新显式抓取接口文档与 P3 门禁说明。尚未接入宿主 bootstrap、产品页面、控制服务写路由或正式 Management API，也未使用真实账号、订阅和管理密钥。

### 2026-12-17 · Windows ARM64 原生 CI 超时修正

- 推送 `b0a3a61` 触发的 [Platform backend and core checks](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/49984959118) 中，Windows 11 ARM 任务的 67 项后台测试、官方归档校验和四组离线配置检查全部通过，失败只发生在真实内核生命周期的第二次启动，返回 `RUNTIME_START_TIMEOUT`。
- 对照此前同平台通过的 [运行](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/49700874777)，确认本轮新增一次快照切换后的内核启动，默认十秒期限在托管 ARM 运行器上出现临界超时。没有证据表明 `b0a3a61` 的订阅代次改动引入运行器回归。
- 将受信后台运行器默认启动期限从十秒提高到二十秒，保留静默内核、错误认证和输出超限的快速失败测试覆盖。原生生命周期探针增加阶段日志，便于区分首次启动、快照切换和第二次启动。
- 本机回环验证结果为运行器 28/28、六份官方归档导入及本机 ARM64 内核生命周期通过。修正提交 `96e0586` 推送后的 [六平台 CI](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/49990036190) 六项任务全部成功，Windows 11 ARM 原生生命周期步骤通过。未把本机 ARM64 结果当作 Windows ARM64 证据。

### 2026-12-17 · 来源变更取消本地抓取

- 来源 URL 实际变化后，`updateSource()` 在 SQLite 事务提交后中止同一 store 句柄的在途抓取；仅重命名不会取消。`removeSource()` 删除成功后中止同一句柄的在途抓取。
- 其他句柄或进程中的请求不能由本句柄取消，仍依靠刷新票据拒绝过期结果提交。没有改动控制服务路由、Magpie options 或账号接口。
- 新增合成 fetcher 回归，覆盖重命名继续发布、URL 变化及删除触发取消并拒绝旧结果。定向抓取测试 22/22 通过，平台工作流对应的 12 个后台测试文件 163/163 通过，固定宿主清单测试通过。
- 本轮代码与文档改动尚未提交或推送，推送后的六平台 CI 待核对。

### 2026-12-17 · P3 合成出口操作协调

- 新增后台 `createExitOperations()`，串行化同一实例内针对同一出口的启用、停用和快照切换，并要求调用方提交期望的数据库代次。它不提供跨进程锁，也不接入页面、HTTP 写路由或 Magpie options。
- 启用先保存启用状态，再启动新代次运行器。停用先保存关闭意图，再按运行器已观察到的代次停止。两条路径都在结束时读回配置与本运行器状态，部分失败时保留实际状态，不自动补偿或重试。快照切换复用现有运行器并只核对结果。
- 状态投影只公开有限配置字段、运行状态和固定错误码。无本地运行器记录标记为未观察，不能解释为其他进程已停止。细节见[后台运行器](docs/core-runtime.md)。
- 本机完整工作流回归 176/176，固定宿主清单测试通过，`git diff --check` 通过。此次运行使用此前获准的本机回环监听权限。
- 已核对推送基线 `cd62ff6` 对应的六平台 CI 全部成功。本批尚未提交或推送，改动尚无远端 CI 结果。
- **P0 产品验收仍未闭环。** 双页面首次引导竞争和产品 native 重连仍待受信页面引导能力及真实产品环境验证，本批后台协调器不扩大这项验收结论。

#### 出口操作协调六平台 CI 完成

实现与测试已提交为 `00fac16` 并推送至 `origin/main`。[本轮 CI](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/50013402893)六个平台全部成功，包含新增的协调器测试和平台原生内核生命周期步骤。工作区已核实干净。

这轮只完成后台合成操作闭环。协调器仅在单个实例内按出口串行化，跨实例仍由数据库代次和运行器拒绝过期操作。P0 双页面受信引导竞争及产品 native 重连尚未验证，管理页面继续暂缓。

### 2026-12-17 · P3 账号绑定策略核对器

- 在不接宿主、页面、数据库、Management API、密钥或写路由的范围内，新增纯函数 `evaluateBindingChange()` 与 `evaluateBindingRestore()`。
- 输入只接受已规范化的身份状态、完整可见配置指纹、原始代理值、最近一次确认写入值、当前值和拟设置值。`inherit`、`unknown` 与 `untracked` 分开表示，代理字符串不会进入结果。
- 改绑要求当前目标仍等于原先确认状态。解绑恢复还要求身份唯一可选、完整可见配置指纹未变化、当前值仍等于插件最近确认写入值。外部改动、身份歧义和缺失观察分别返回固定 `conflict` 或 `unknown` 原因码。未知差异使用 `null`，不伪装成已确认无变化。
- 新增 13 项纯函数测试和[策略说明](docs/account-binding-policy.md)，并把测试加入六平台工作流。沙箱内回环回归曾因权限拒绝监听而失败，获授权的沙箱外完整回归最终 **189/189 通过**，`git diff --check` 通过。
- 该核对器只产生可展示的操作提议，不是写入许可、CAS 或账号兼容验收。P0 双页面受信引导、产品 native 重连和正式账号保存仍未闭环。

### 2026-12-18 · P3 账号绑定基线加密持久化

- schema v7 新增后台私有 `account_bindings` 表。完整账号标识、首次观察代理值、最近接受值、最后确认写入值及待核对操作使用 profile 密钥加密，身份查重使用 profile 密钥生成的摘要。绑定详情不进入普通 profile 视图，也没有页面或 Management API 写路由。
- `createBinding()`、`stageBindingChange()`、`stageBindingRestore()`、`resolveBindingOperation()`、复核、采纳当前状态及释放记录均在本地 SQLite 事务和代次检查下运行。待执行操作先落盘，未知结果不重发；只有身份、完整配置范围、目标值和预期范围都精确匹配读回时才确认。
- 绑定及未决目标会阻止出口退休、历史清理或来源删除。加密备份覆盖绑定记录；恢复到新 profile 后要求重新核对，未决操作变为 `unknown`，不会自动重放。
- 定向策略和存储测试 **20/20** 通过，覆盖确认后改绑切换出口引用、备份恢复后的已完成绑定复核。六平台工作流中的 15 个后台测试文件本机回归 **196/196** 通过，日志为 `runtime/account-binding-storage-final.log`。回归修复了首次插入的局部变量引用、恢复操作的目标校验分支及测试中的错误变量引用。
- 本批只验证合成数据和本地存储，未调用账号服务、未写真实账号、未接入页面或受信 bootstrap。记录代次只保护插件本地状态，不能阻止其他客户端在正式整表保存窗口内修改配置。P0 页面认证及产品 native 重连仍未闭环；六平台 CI 尚未运行。
- 首次六平台 CI 在 [run 50183079077](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/50183079077) 中发现 Windows 2025/x64 的两个恢复测试在删除临时目录时遇到 `EBUSY`，该平台其余 98 项通过。原因是测试清理顺序没有先关闭恢复后的数据库句柄。现已改为关闭全部 profile 后再删除目录，聚焦测试 7/7 通过。修订后的六平台 CI 结果待核对。

#### 2026-12-18 · P0-D Gemini 原生登录准入核验

- 基于固定 Magpie 源码 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`，新增只在测试 overlay 中启用的 Gemini 候选。既有 Codex/Claude 候选仍只接受各自 ID，没有扩大原有范围。
- 通过真实 admin handler 与公开 GET 核对合成 Gemini 账号。唯一有效登录的代理变更保留目标旧代理、兄弟账号代理和已种入的 Provider 配置；重复身份、公开登录列表内有失效账号、显式模型选择均零保存拒绝。成功结果仅为 `config-observed/health-unverified`。
- Gemini 定向探针 **1 个顶层 / 4 个叶用例通过**，包内运行 2.443 秒。admin-api 全套 **32 个顶层 / 164 个叶用例**在同一进程连续三轮通过，无跳过项，包内总运行 148.678 秒。日志为 `runtime/p0-admin-api-gemini-focused.log` 和 `runtime/p0-admin-api-gemini-full-repeat.log`。
- 补充包含 P0-H 写锁的合并复跑，**34 个顶层 / 174 个叶用例**连续三轮通过，无跳过，包内总运行 155.517 秒。日志为 `runtime/p0-h-gemini-combined-repeat.log`。
- 探针只使用合成凭据、离线 catalog、临时 HOME 和固定上游源码；不登录 Google、不启动 Gemini CLI、不发送 AI 请求，也不验证真实代理流量。它不是产品写入许可或正式支持名单。
- 上一版 `5531401` 的 [六平台 CI](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/50184206986) 六个任务均成功。本轮 Go overlay 位于工作流 path filter 之外，因此本次推送不会自动触发该六平台 CI，也没有将前一版结果当作本版 CI。
- 下一项继续审计独立 Key 供应商，以公开 KeyID 为目标，验证预设、停用、删除、更换和排序变化时的身份及其他代理保留。

#### 2026-12-18 · P0-Key 独立 API Key 身份核验

- 基于固定 Magpie 源码 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`，新增仅在测试 overlay 启用的 KeyID 候选；既有 Codex、Claude 和 Gemini 候选没有变更。候选只使用正式公开 `KeyList` 中的 KeyID，不读取 API Key。
- 自定义供应商与 OpenRouter 预设通过合成夹具核对。验证启用与停用 Key 的独立映射、目标旧代理和兄弟 Key 代理保留、Key 顺序变更后的旧预览冲突、删除只清除对应 KeyID、轮换把代理映射迁移至新 KeyID，以及显式模型选择和重复 KeyID 在保存前拒绝。
- Key 专项 **1 个顶层 / 8 个叶用例**通过。admin-api 全套 **33 个顶层 / 172 个叶用例**连续三轮通过，0 跳过，包内总运行 146.364 秒。日志为 `runtime/p0-admin-api-key-full-repeat.log`。
- 加入 P0-H 写锁的管理接口联合回归 **35 个顶层 / 182 个叶用例**连续三轮通过，0 跳过，包内总运行 159.005 秒。日志为 `runtime/p0-h-key-combined-repeat.log`。
- 使用合成密钥、临时 HOME、离线网络保护和固定上游源码。未访问 Key 供应商、未发 AI 请求、未验证代理健康或真实流量。原版 `Provider.Save` 会按当前 KeyList 清理已删除 KeyID 的映射，轮换则将映射迁移至新 KeyID。这不是正式支持名单或真实账号写入许可。
- 下一项审计插件 OAuth 与 API 登录的公开身份边界，重点核验重复、缺失或变化的账号标识是否会被拒绝。

#### 2026-12-18 · P0-Plugin 插件 OAuth 与 API 登录身份核验

- 基于固定 Magpie 源码 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`，新增只用于测试 overlay 的插件候选。既有 Codex、Claude、Gemini、Key 候选保持原样。runner 加入插件测试文件和选择器。
- OAuth 与 API 登录分别以公开登录 `User` 作候选身份。唯一且可用的当前身份通过真实管理处理器保存后，完整 Provider 状态和兄弟登录代理保持原值；原版 `plugin.ProxyFor` 对两个合成内部账号句柄都解析到独立映射。
- 覆盖重复 `accountId` 产生的槽位后缀、缺失身份后的通用标签和 API key 末四位提示、公开重复身份、重复账号移除后的槽位折叠、账号 ID 改名及 metadata email 改名。歧义或旧代理映射成为孤儿的情况都在保存前拒绝，旧预览在标识变更后冲突。
- 新证据显示正式公开 DTO 不揭示 `User` 来自 `accountId`、`metadata.email` 或 `email`。把邮箱从 `accountId` 移到 `metadata.email` 可产生相同的完整公开 DTO。当前唯一 metadata email 可经候选检查，但 DTO 本身无法证明其持久稳定性，记录中不据此扩大身份准入结论。
- Plugin 定向测试 **1 个顶层 / 8 个叶用例**通过，包内 4.806 秒。管理接口全量 **34 个顶层 / 180 个叶用例**同一进程连续三轮通过，0 跳过，包内 152.591 秒。加入 P0-H 写锁后的联合回归 **36 个顶层 / 190 个叶用例**连续三轮通过，0 跳过，包内 165.352 秒。
- 日志保存在忽略目录 `runtime/p0-admin-api-plugin-focused.log`、`runtime/p0-admin-api-plugin-full-repeat.log` 和 `runtime/p0-h-plugin-combined-repeat.log`。检查发现六平台工作流只监听 `plugin/**`、`test/**` 和工作流文件，本轮只改 P0 overlay、runner 与审计文档，因此推送后不会触发该工作流，也不沿用前一提交的 CI 结果。
- 探针只使用合成认证、临时 HOME、测试缓存插件声明和上游离线网络保护。未执行第三方插件、未访问认证服务、未发 AI 请求或验证真实流量。这不是正式写入许可或插件支持名单。
- 本版本完成后复核普通 Claude 的已有回归边界，特别是切回 CLI-only 登录失败时的状态保持，以及解绑最后一条账号代理映射后的网关继承和客户端环境清理。

### 2026-12-18 · P0-E 已隔离 Claude 双登录核验

- 在保持 `isolated=true` 的合成 Claude 配置中加入两条独立 Magpie 登录 B/C，同时保留 CLI 账号 A 的五个合成 Claude Code 文件。B/C 分别绑定代理后，原版 `ProxyOfLogin` 各自返回对应代理。
- 正式 `/login/switch` 对隔离配置返回 HTTP 400，首选账号及 Provider 状态保持不变。通过 `/provider/arrange` 双向调整 B/C 顺序后，`FirstLogin` 随顺序变化，账号各自的代理保持不变。最后恢复两条原代理并检查完整 Provider。
- 五个合成 Claude Code 文件逐一核对存在状态、内容、权限和修改时间，凭据与 profile 仍指向 CLI 账号 A。另保留 lapsed CLI 登录、缺失/无效客户端文件和非 true 隔离字段的拒绝边界。
- 隔离 Claude 定向测试 **4 个顶层 / 9 个叶用例**连续三轮通过，包内 12.044 秒。管理接口全量 **35 / 181**、加入 P0-H 写锁的联合回归 **37 / 191** 均连续三轮通过、0 跳过。联合运行 165.275 秒，日志为 `runtime/p0-admin-api-isolated-dual-focused-repeat.log`、`runtime/p0-admin-api-isolated-dual-full-repeat.log` 和 `runtime/p0-h-isolated-dual-combined-repeat.log`。
- 使用固定 Magpie 源码、合成认证、临时 HOME 和离线网络保护。没有启动 Claude Code、调用供应商、发模型请求或验证真实代理流量，也未切换隔离模式。结果不构成真实 CLI 行为、写入许可或正式支持名单的证据。
- 六平台工作流的变更路径过滤只包含产品插件、普通测试及工作流文件。本轮改动位于 `spikes/`、审计文档和进度记录，推送不会触发该工作流，因此不沿用上一提交的 CI 结论。
### 2026-12-18 · 普通 Claude 边界定向复核

- 在固定源码、临时 HOME 和 macOS 禁用钥匙串条件下，定向运行普通 Claude 的切换与解绑回归。切换到 Magpie 登录 B 成功，返回 CLI-only 登录 A 得到 HTTP 400 `MAGPIE_NO_KEYCHAIN`。读回显示 B 仍活动，两条代理映射和各自解析结果保持不变。
- 账号绑定/改绑/逐项解绑序列验证最后一条映射删除后，网关对两条登录均继承供应商代理。Claude Code 客户端托管 HTTP、HTTPS、NO_PROXY 变量和归属记录移除，无关环境设置保留。
- 两个顶层回归各选择一个 Claude 子用例，连续三轮通过，0 跳过，包内 5.136 秒。日志为 `runtime/p0-admin-api-ordinary-claude-boundaries-repeat.log`。
- 测试使用合成凭据和临时客户端文件，没有启动 Claude Code 或发送模型请求。结果只覆盖固定源码配置行为。
- P0-H 的整表保存最后重读与提交之间仍存在外部覆盖窗口。下一项先枚举固定源码内未覆盖的内置订阅、Key 预设及迁移状态，再选取候选验证身份与保留规则。

### 2026-12-18 · 固定源码账号与 Key 计划盘点

- 核对固定上游归档 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`，本地归档 SHA-256 为 `26d762f18e75280640f3a8943781d26a889d15b58266030ca0be2794d39108a3`。检查 `provider.accountIDs`、`retiredBuiltins`、`Accounts()`、迁移状态和 `PresetDef.KeyPlans`。
- 静态内置订阅 ID 共 19 个，其中 14 个列入退役并由插件承接。它们不是当前用户的实际登录账号数。迁移状态定义为 `moving`、`plugin`、`back`、`failed`、`removed`。
- 识别十个 Key 计划预设。现有 Key 探针尚未逐项覆盖。原生账号矩阵还缺 Copilot 和 ChatGPT API。
- 本版只更新盘点文档，没有改产品代码或扩大账号准入范围。下一版优先开展 Copilot 主机身份区分及旧映射迁移的合成离线探针。

### 2026-12-18 · P0-Copilot 主机身份与旧映射迁移

- 基于固定源码 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`，新增只存在于 test overlay 的 Copilot 候选。GitHub `mona` 与不同 GitHub Enterprise 主机上的 `mona@a.ghe.com`、`mona@b.ghe.com` 使用分离的公开身份和代理映射。
- 通过正式管理处理器及公开 GET 验证旧 GHE 登录从未限定主机的 `mona` 迁至主机限定名称。稳定登录 ID 保留，目标旧代理随账号迁移，兄弟账号与规范孤儿映射保留。同名 GitHub 登录存在时，旧映射继续属于 GitHub 身份，GHE 账号可单独绑定。
- 账号移除后旧预览零保存冲突。畸形主机名和空登录名拒绝，合法大小写登录名加规范小写主机接受。
- Copilot 定向探针 **5 个顶层 / 5 个叶用例**连续三轮通过，0 跳过，包运行 5.455 秒。完整 admin-api **40 / 186**、纳入 P0-H 的联合选择 **42 / 196** 均同进程连续三轮通过，0 跳过。包运行分别为 159.803 秒和 173.957 秒。
- 日志保存在忽略目录 `runtime/p0-admin-api-copilot-focused-repeat.log`、`runtime/p0-admin-api-copilot-full-repeat.log` 与 `runtime/p0-h-copilot-combined-repeat.log`。`git diff --check`、`bash -n` 与 `gofmt` 检查通过。
- 测试使用合成 token、临时 HOME、固定源码和上游离线网络保护。没有访问 GitHub/GHE、运行 Copilot、发送 AI 请求或验证真实代理流量。六平台工作流的路径过滤不包含本轮 `spikes/` 与文档改动，推送不会触发该 CI，本轮证据不沿用旧提交的结果。
- 下一项核验 ChatGPT API 同一邮箱的多注册客户端身份，关注公开名称、代理映射隔离以及旧预览处理。仍按固定源码与合成数据边界执行。

### 2026-12-18 · P0-ChatGPT API 多注册身份核验

- 基于固定 Magpie 源码 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`，新增仅在 test overlay 启用的 ChatGPT API 候选。两个合成注册共用邮箱和 subject，公开登录名按序号区分。探针在测试内部核对登录名与各自 `clientId` 的对应关系，同时断言公开 GET 不包含注册 `clientId`。
- 通过真实管理处理器独立改绑其中一个登录的代理，验证目标与兄弟登录分别解析到原有及新代理，且完整合成登录凭据与注册记录未变化。目标和兄弟代理、规范孤儿映射均被保留。
- 覆盖注册移除后的旧预览冲突，以及公开身份重复、失效登录和显式模型选择的保存前拒绝。所有拒绝场景零次保存。
- ChatGPT API 定向探针 **3 个顶层 / 5 个叶用例**连续三轮通过，无跳过，包内总运行 3.194 秒。含 P0-H 写锁的管理接口联合回归 **45 个顶层 / 201 个叶用例**连续三轮通过，无跳过，包内总运行 182.172 秒。日志为 `runtime/p0-admin-api-chatgpt-focused-repeat.log` 和 `runtime/p0-h-chatgpt-combined-repeat.log`。
- `git diff --check`、`bash -n` 和 `gofmt` 检查通过。测试仅使用合成认证、临时 HOME、固定源码和离线网络保护。没有登录 ChatGPT、访问 OpenAI、发送模型请求或验证真实代理流量。这不构成正式支持名单或真实账号写入许可。
- 六平台工作流不监听本轮 `spikes/` 与文档路径，推送不会触发该 CI，因此未把此前提交的 CI 结果当成本版结果。
- 下一项逐一核验固定源码标记的十个 `KeyPlans` 预设：`zhipu`、`zai`、`stepfun`、`stepfun-cn`、`xiaomi`、`baidu-qianfan`、`tencent-cloud`、`huaweicloud`、`volcengine`、`siliconflow`。

### 2026-12-18 · P0-KeyPlans 十个预设代理保存核验

- 新增仅在 test overlay 启用的 `KeyPlans` 探针，逐项覆盖 `zhipu`、`zai`、`stepfun`、`stepfun-cn`、`xiaomi`、`baidu-qianfan`、`tencent-cloud`、`huaweicloud`、`volcengine` 和 `siliconflow`。每项使用两个合成 Key，主 Key 和第二 Key 分别绑定不同计划区域。
- 通过真实管理处理器改绑第二 Key 的代理，验证公开五字节 KeyID、主 `Provider.KeyPlan`、第二 Key 的 `KeyAccount.Plan`、目标代理和兄弟代理均按预期保留。现有 Provider 的计划元数据未被清除。
- 定向测试 **2 个顶层 / 20 个叶用例**连续三轮通过，无跳过，包内总运行 24.680 秒。含 P0-H 的管理接口联合回归 **47 个顶层 / 221 个叶用例**连续三轮通过，无跳过，包内总运行 198.530 秒。日志为 `runtime/p0-admin-api-key-plans-focused-repeat.log` 和 `runtime/p0-h-key-plans-combined-repeat.log`。
- `git diff --check`、`bash -n` 和 `gofmt` 检查通过。公开 DTO 未提供完整的每 Key 计划编辑字段，所以结果只证明已有计划型 Provider 的保存保留行为，不能扩大为 DTO 重建安全结论。未访问供应商、未发送模型请求、未验证真实流量。
- 已核验计划变化后的旧预览冲突和十个预设各自计划区域的端点选择。切回 Provider 当前主计划时，原版将该 Key 的 `Plan` 规范化为空，表示跟随 Provider 主计划。后续保留真实供应商行为和跨版本差异核对。

### 2026-12-18 · P0-KeyPlans 上游版本兼容复核

- 对照固定源码 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf` 与公开上游 `2cf5f35ef09add4d86eb5d5bdf613897b12688be`。十个 KeyPlans 预设的计划 ID 和端点选择一致。Volcengine Agent Plan 新增 `deepseek-v4.1-flash-1214` 及对应模型事实，其余九个预设没有计划配置变化。
- 新版 Provider 增加用户编辑时间戳 `Edited`。合成代理编辑后该值按预期变化。探针只从全字段比较中排除 `edited`，并单独确认它已更新，其余持久化字段仍逐项精确比较。
- 新版 `AccountAdded` 会影响账号和 Key 的模型可服务判断。代理保存处理器保留现有该字段。十个预设均通过第二 Key 独有合成模型的保存与归属核对，确认编辑代理没有清掉覆盖，也没有把模型开放给主 Key。
- 固定版本与上游快照的 KeyPlans 定向测试分别连续三轮 **2 / 20** 通过，无跳过。固定版本含 P0-H 的管理接口联合回归连续三轮 **47 / 221** 通过，无跳过，运行 199.935 秒。日志位于 `runtime/p0-admin-api-key-plans-upstream-2cf5f35-repeat.log`、`runtime/p0-admin-api-key-plans-fixed-d4ac6cb-repeat.log` 和 `runtime/p0-h-key-plans-cross-version-regression.log`。
- `git diff --check`、`bash -n`、`gofmt` 检查通过。上游 `ReplaceKey` 把 `AccountAdded` 按 KeyID 迁移目前只有源码依据，尚未有该字段的轮换运行时探针。没有访问真实供应商、账号或代理流量。
- 下一批已补测 `AccountAdded` 随 Key 轮换迁移时的模型归属和账号代理映射，并在固定版本与上游快照分别复跑。

### 2026-12-18 · P0-KeyPlans Key 轮换跨版本核验

- 新增仅用于 test overlay 的轮换探针，通过正式 `/keys/replace` 处理器逐项测试十个 KeyPlans 预设。使用合成 Key，把第二 Key 换成新值，再核对 Key 计划、主 Key 状态及目标与兄弟代理映射。
- 固定源码 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf` 和上游快照 `2cf5f35ef09add4d86eb5d5bdf613897b12688be` 均将目标代理从旧 KeyID 迁移到新 KeyID，保留其计划和主 Key 代理。新版的 `AccountAdded` 合成模型只随目标 Key 迁移，旧 KeyID 与主 Key 均不再提供该模型。固定版本早于该字段，因此不据此宣称旧版支持此项行为。
- 两个源码版本的 KeyPlans 定向选择各为 **3 个顶层探针 / 30 个叶用例**，连续三轮通过、0 跳过。含 P0-H 的管理接口联合回归为 **48 / 231**，连续三轮通过、0 跳过，运行 205.894 秒。日志位于 `runtime/p0-admin-api-key-plans-rotation-fixed-d4ac6cb-repeat-current.log`、`runtime/p0-admin-api-key-plans-rotation-upstream-2cf5f35-repeat-current.log` 和 `runtime/p0-h-key-plans-rotation-regression-current.log`。
- 新增探针将与网关额度通知无关的本机回调设为空操作。测试只使用固定源码、上游快照、合成 Key 和离线网络保护，没有访问供应商、真实账号或代理流量。
- 此批只完成合成管理状态的源码兼容核验，不改变产品账号支持范围，也不构成公开发布或真实账号写入许可。该批只涉及 `spikes/` 与文档，不在六平台工作流监听路径内，因此推送后不会触发该 CI。

### 2026-12-18 · Magpie v0.1.6663 发布源码映射与 KeyPlans 复核

- 官方 Magpie 源码标签 `v0.1.6663` 指向 `4b04acd21bd422a9d8bcf43be287d3df59b27fef`。源码发布工作流把标签引用传给 `yetone/magpie-releases`，发布工作流按该引用检出源码。官方构建运行 `50334629656` 的 macOS ARM64 日志显示 `REF: v0.1.6663`，并记录 `HEAD is now at 4b04acd`。发布记录于 2026-12-18 16:37:36 UTC 可见，映射依据包含该次构建日志。详细说明见[兼容性证据](docs/compatibility-evidence.md#官方-v016663-发布版的源码引用核对)。
- 该源码相对已测快照 `2cf5f35ef09add4d86eb5d5bdf613897b12688be` 前进 46 个提交。相关差异包括 Qianwen 每 Key 登录状态跟随 Key 替换，以及新增 ModelScope 多区域 KeyPlans 预设和更新 Volcengine 计划模型。
- KeyPlans 探针按被测源码的 preset 实际能力动态纳入 ModelScope。官方 `v0.1.6663` 源码 11 项预设下 **3 个顶层探针 / 每轮 33 个叶用例**连续三轮通过，0 跳过，54.645 秒。固定资格源码仍为十项，**3 / 每轮 30 个叶用例**连续三轮通过，0 跳过，31.804 秒。日志为 `runtime/p0-admin-api-key-plans-release-v0.1.6663-modelscope.log` 和 `runtime/p0-admin-api-key-plans-fixed-d4ac6cb-release-refresh.log`。
- `git diff --check`、`bash -n`、`gofmt` 检查通过。测试只使用官方源码检出、合成账号、合成 Key 和离线网络保护。没有安装或启动 Magpie 应用，没有访问供应商、真实账号或代理流量。
- 这补齐了一个官方源码版本映射和其 KeyPlans 合成处理器证据，尚未在发布版 Magpie 应用中加载插件或通过真实宿主验收。项目仍没有可发布的插件版本；P0 页面受信引导和正式产品接入门禁保持未通过。

### 2026-12-18 · v0.1.6663 官方源码 P0-H 完整回归

- 官方 `v0.1.6663` 源码的完整管理接口与 P0-H 写锁选择在修正 `Provider.Edited` 比较后，连续三轮通过，**48 个顶层 / 每轮 216 个叶用例**，0 跳过，包内 234.820 秒。日志为 `runtime/p0-h-key-plans-official-v0.1.6663-fixed.log`。
- 固定资格源码使用同一选择连续三轮通过，**48 个顶层 / 每轮 213 个叶用例**，0 跳过，包内 203.640 秒。日志为 `runtime/p0-h-key-plans-fixed-after-edited.log`。
- 比较器只排除官方新增的 `edited` 审计时间戳。其余持久化字段继续逐项严格比较。两次回归都保留了已有 `LIMIT` 记录，写锁无法阻止读写间隙内的外部写入，这个行为是已知边界，不是本次失败。
- 这证明 test overlay 在官方发布源码和固定资格源码上的合成管理处理器回归均通过。仍未在发布版应用中加载插件，未验证受信宿主接入、真实账号、真实供应商或代理流量，因此项目仍没有可发布的插件版本。

### 2026-12-19 · 发布兼容性批次后的本机产品回归

- `bash test/manifest.sh` 通过，固定上游的插件清单探针 **1 / 1** 通过。
- 使用项目六平台工作流相同的 15 个 Bun 测试文件，在允许本机回环监听的环境中运行 **196 / 196**，0 失败，运行 17.33 秒。日志为 `runtime/local-full-bun-after-v0.1.6663-privileged.log`。
- 同一命令在默认沙箱中出现 60 个失败，全部集中在 `127.0.0.1` 监听被拒绝，未把该环境结果计入产品回归。获得本机回环权限后所有失败消失。
- 这次回归覆盖后台存储、订阅解析与抓取、计划刷新、固定内核配置、离线导入、运行器、宿主生命周期、SOCKS5/HTTP 入口、只读控制服务、账号绑定策略和绑定记录。它没有改变页面受信 bootstrap、真实账号、真实供应商、真实发布版宿主和六平台 CI 的未验状态。

### 2026-12-19 · Magpie v0.1.6712 发布映射与页面引导安全审计

- 官方源码标签 `v0.1.6712` 的带注释标签对象 `d19e8afd2a7b24b1e24a1dfc1b5911bf56881f24` 指向提交 `439ca1031225f13a4be7d0a1d193d4a31cdba325`。发布工作流 `50412351813` 总体成功，macOS ARM64 日志确认检出该标签，Developer ID 签名、公证、staple 和 Gatekeeper 检查均成功。
- Windows amd64 与 ARM64 的发布运行检查均启动并响应网关，但两项 `Check the signatures` 都是 `skipped`，因此不记录为 Windows 签名已验证。
- 只读审计 `internal/gui/pluginpage.go`、`internal/gui/pagebridge.js` 和 `internal/gui/assets/pluginpages.js`。页面 `hello` 只提供主题、上下文、服务地址和可见状态，窗口只处理对应 iframe 的消息。页面资源 HMAC token 只用于资源路径和页面隔离，没有与项目 profile control token 建立认证契约。`Origin: null`、opaque origin 和 loopback `Host` 不能作为受信页面身份。
- 本批没有下载、安装或运行官方发布应用，也没有在该发布应用中加载插件。196 / 196 本机回归仍是合成/隔离证据，未替代发布应用端到端验收。
- 结论保持不变：最新官方发布的源码映射已补齐，但受信页面 bootstrap 门禁未通过，插件仍不能发布。不得用 loopback 或 `Origin: null` 引导后台 token，也不得把 token 写进 Magpie options。
- 详细记录见 [兼容性证据](docs/compatibility-evidence.md#官方-v016712-发布版的源码引用与页面引导审计)。下一步继续只做不挂载宿主的合成后台工作，页面接入等待 Magpie 提供页面专属受信引导能力。

### 2026-12-19 · 账号绑定持久化六平台 CI 结果核对

- 修复后的提交 `5531401d326afee57abbd5d6abe0bfa515ee3daa` 对应六平台工作流运行 `50184206986`，总体状态为 `completed/success`，六个矩阵任务全部成功。
- macOS 26 ARM64、macOS 15 Intel、Ubuntu 24.04 x64、Ubuntu 24.04 ARM64、Windows 2025 x64 和 Windows 11 ARM64 均通过绑定记录测试、原生导入配置检查及内核生命周期入口。Windows 任务还通过 ACL 脚本和 Bun ACL 探针。
- 这次结果只覆盖该提交中的后台测试和合成数据。它没有验证官方发布版应用中的插件加载、页面受信 bootstrap、真实账号、真实供应商或真实代理流量。P0 页面门禁仍未通过，项目仍不能发布。

### 2026-12-19 · Magpie v0.1.6712 官方源码 P0-H 回归

- 在官方 `v0.1.6712` 源码提交 `439ca1031225f13a4be7d0a1d193d4a31cdba325` 上运行完整管理接口和 P0-H 写锁选择，连续三轮通过。每轮为 **48 个顶层 / 216 个叶用例**，0 跳过，包内运行 234.522 秒。日志为 `runtime/p0-h-key-plans-official-v0.1.6712.log`。
- 探针覆盖账号绑定、订阅、Key、KeyPlans、插件登录、Copilot 主机身份、ChatGPT API 注册、Claude 隔离状态、保存前拒绝、读回冲突和写锁中断。官方版本动态包含 ModelScope KeyPlans 预设。
- 运行只检出并编译官方源码的 test overlay，使用合成凭据、临时目录和离线网络保护。没有安装或启动 Magpie 应用，没有访问供应商或真实账号，也没有验证真实代理流量。日志继续保留外部写入竞态的 `LIMIT` 记录，不能把回归结果提升为产品发布许可。
- 该结果只增加最新官方源码的后台兼容性证据。页面受信 bootstrap、官方发布应用内插件加载、真实宿主重连和正式账号保存仍未验证，项目仍不能发布。

### 2026-12-19 · 文档推送后的六平台 CI 同入口本机回归

- 文档提交 `85f1b4f` 推送后，按 `.github/workflows/platforms.yml` 非 Windows 任务使用的同一 15 个测试文件，在允许本机回环监听的隔离环境中运行 **196/196**，0 失败，运行 17.31 秒。日志为 `runtime/local-ci-15-files-after-doc-push.log`。
- 默认沙箱先运行同一命令时，失败全部来自 `127.0.0.1` 监听权限拒绝。放行本机回环后所有用例通过，因此不把沙箱失败计入产品回归。
- 该回归仍只覆盖合成数据、隔离目录和后台代码。它没有验证官方发布应用加载插件、页面专属受信 bootstrap、真实宿主重连、真实账号或真实代理流量，发布门禁仍未通过。

### 2026-12-19 · Magpie v0.1.6730 本机页面加载实验

- 按用户授权升级本机 Magpie。官方 `magpie-darwin-arm64.zip` 本地副本的 SHA-256
  `cd0623f36da7f32966d2fbd0285de3d76e9b9db8793a4a76f676ab16ad1775cf` 与官方
  `SHA256SUMS` 一致。当前应用和 CLI 均为 `0.1.6730`，旧应用副本保存在
  `/private/tmp/magpie-upgrade-20261219-v6730/old-install-6712/magpie.app`。
- v0.1.6730 CLI 已识别并启用本项目插件，Web 宿主启动于
  `http://127.0.0.1:3441/?k=local-plugin-experiment-20261219`。页面列表返回插件资源地址，
  bridge 返回 `HTTP 200`，CSP 为 `sandbox allow-scripts` 且 `connect-src 'none'`。
  证据见 `runtime/magpie-plugin-list-v6730.json`、`runtime/magpie-web-plugin-experiment-v6730.log`、
  `runtime/magpie-v6730-plugin-pages.json` 和 `runtime/magpie-v6730-bridge.headers`。
- 该版本仍没有页面专属受信 bootstrap、profile control token 交付或可信页面身份 API。
  `Origin: null`、opaque origin、loopback `Host` 和公开 service 路由仍不能作为页面身份，
  也不能把控制 token 写入 Magpie options。
- 早期升级记录曾把签名和 Gatekeeper 记为通过。随后在默认沙箱内、macOS 15.7.3 上复验时，
  `codesign -v --deep --strict` 报 `invalid signature`，`spctl --assess --type execute`
  报 `internal error in Code Signing subsystem`。当时未计为通过。后续沙箱外复验已通过，
  这一环境限制及更正见下节。
- 这批实验确认了“可以安装和加载页面资源”，没有确认后台受信控制、真实账号、真实订阅、
  真实代理流量、native 重连或宿主重启恢复。结论仍是插件不能发布为可用版本。
- 文档推送后按六平台工作流的非 Windows 同一 15 个测试文件在允许本机回环监听的环境中复跑，
 结果为 **196 pass / 0 fail**，用时 17.67 秒。日志为
  `runtime/local-after-v6730-doc-push.log`。该复跑只确认后台回归没有被文档批次影响。

### 2026-12-19 · 原版 Magpie 的用户主动配对

- 用户明确说明不依赖 Magpie 上游改造。复核已有的 `magpie.page.service` 后，纠正“必须等待
  上游提供秘密 bootstrap API 才能继续”的判断，采用[本机命令签发一次性码、用户主动配对](docs/page-pairing.md)。
- 新增 opt-in 页面服务。默认入口不打开 profile、钥匙串或代理，页面只读取实验开关并导航到
  SDK 提供的 Web service。签发凭据留在私有交接文件，配对码两分钟有效且只能使用一次，
  页面换得十五分钟只读会话。profile control token 和 Magpie 管理 key 不进入页面或 options。
- 公开页面壳不包含凭据。状态读取、过期、单独撤销、并发用码、宿主替换、Origin/Host、
  请求体限制和私有文件校验均有测试。当前只返回实验连接身份，不接业务写入。
- 本机新增测试 **13/13**，与既有后台联合回归 **209/209**、0 失败，17.75 秒。
  日志为 `runtime/page-service-focused.log` 与 `runtime/page-pairing-full-final.log`。
  固定宿主清单测试 **1/1**，日志为 `runtime/page-pairing-manifest.log`。
- 官方 Magpie **v0.1.6730** Web 已完成两次完整成功的真实 parent/SDK/iframe 实验，每次
  七项检查通过，覆盖配对、重复用码拒绝、两个独立页面、单独撤销、真实宿主重启、旧会话拒绝
  和显式重新配对。日志为 `runtime/page-web-click-diagnostic.log` 与
  `runtime/page-web-official-verified.log`，结构化结果保存在
  `runtime/page-web-official-verified-proof.json`，截图为 `runtime/page-web-official-paired.png`。
- 补齐“实验未开启时不导航服务端口”的页面保护后，再以全新隔离环境通过同样七项检查，
  记录为 `runtime/page-web-opt-in-final.log`。
- 实验修正了 sandbox 不允许 HTML 表单提交的问题，改用按钮及键盘事件。浏览器驱动显式选择
  实际侧栏入口、激活待操作页面，并验证点击送达当前 iframe，不模拟 SDK 返回值或网络响应。
  早期驱动失败和诊断日志保留。
- 全部应用实验使用独立 HOME、配置和浏览器上下文，关闭账号和钥匙串发现并阻断公网请求。
  没有修改 Magpie 源码、应用包、用户账号或日常配置。options 保持原值，managed profile 未创建。
- 在沙箱外重做 macOS 校验，`codesign` 返回 `valid on disk`，Gatekeeper 返回 `accepted` 与
  `source=Notarized Developer ID`，两者退出码均为 0。此前沙箱内的报错不再作为签名失效证据。
- 页面配对测试已加入六平台工作流。此批仍是连接实验，native 桌面配对、实际 profile 脱敏视图、
  订阅/出口页面操作和正式账号保存继续待验，不发布可用插件。

#### 本批提交与六平台 CI 完成

- 实现、页面、配对命令、测试与路线修正已提交并推送为
  `7ea3a4aa4bbc10ccb5efb13aa1f85f5146f6cdb9`。
- 对应该提交的六平台工作流运行 `50465771642` 已完成，整体 `completed/success`。
  macOS ARM64、macOS Intel、Linux x64、Linux ARM64、Windows x64 和 Windows ARM64
  六个任务全部成功。各自适用的后台套件和原生导入、配置、运行生命周期步骤均成功，
  Windows 另外通过两项 ACL 探针。
- 这项 CI 确认新增配对模块的跨平台后台测试通过，不扩大为六平台真实 Magpie GUI、
  实际 profile、真实账号或代理流量验收。证据补记仅更新文档，不重复触发与内容无关的回归。

### 2026-12-19 · Magpie v0.1.6758 与页面配置只读接线

- 用户更新本机应用后，核对 `Info.plist` 和隔离 CLI 均为 **0.1.6758**。
  沙箱外的 `codesign` 严格校验和 Gatekeeper 检查均退出 0，后者报告
  `accepted`、`Notarized Developer ID`。没有下载、重装或修改现有应用。
- 在此版本先复跑原页面配对模式，七项全部通过。增加只读接线后，再用全新隔离环境复跑
  默认模式七项通过，仍未创建 profile。日志分别为 `runtime/page-web-v6758-baseline.log`
  与 `runtime/page-web-v6758-post-profile.log`。
- 新增后台专用 `profileManager` 接线和已配对会话的 `GET /api/profile`。
  与既有控制服务共用白名单 DTO，不返回订阅地址、节点连接、出口认证、profile control token
  或账号绑定记录。默认入口不注入 manager，不打开真实系统凭据。配置句柄只在认证读取后打开，
  并发页面共享一次打开，服务结束关闭句柄。
- 页面加入订阅、节点与出口只读列表。名称按文本显示，断开或读取失败清空旧视图，
  迟到读取按页面代次拒绝。出口展示期望启停状态，同时明确运行状态尚未接入。
  没有业务写路由，没有创建内核运行器、调度器或账号适配器。
- 测试入口仅注入临时 managed profile、合成数据和测试密钥提供方。实际 Magpie Web 的
  parent、SDK、iframe 与服务均保持原实现，两个页面读到相同的订阅、节点和出口；
  真实宿主重启后配置保留，旧会话被拒绝，显式重新配对可读回相同视图。完整配置模式
  复跑均为 **10/10**，最终日志为 `runtime/page-profile-web-v6758-final-ui.log`。
- 首轮配置实验在重启后的附加 HTTP 核对中遇到 404。确认原因是测试脚本沿用旧的宿主资源路径，
  改为重读实际页面列表后通过。首轮日志 `runtime/page-profile-web-v6758.log` 继续保留，
  不计为通过。补跑的一次鼠标坐标偏移也单独保留诊断，最终使用真实键盘事件激活连接按钮，
  并继续断言 iframe 收到了按钮 click，不直接调用业务函数。
- 页面服务测试扩展至 **21/21**，覆盖未认证零打开、双会话共享、白名单过滤、过期与撤销
  期间的迟到读取、大小限制、固定错误、关闭期间的句柄清理和显式重试。联合后台回归
  **217/217**、0 失败，见 `runtime/page-profile-full-v6758-final.log`。
  固定源码清单识别 **1/1**，见 `runtime/page-profile-manifest.log`。
- 本批仍为隔离开发与验证，没有改动日常 Magpie 配置、真实账号或订阅，没有调用系统钥匙串，
  没有验证真实代理流量。产品 native 配对、正式 profile 入口、真实密钥提供方、页面业务写入
  和 Management API 接线继续待验，尚不能发布可用插件。无需改造 Magpie。

#### 本批提交与六平台 CI

- 本批实现、测试和文档已提交并推送为
  `e14b060cd1b59cf9533c9ebb38d25a16ea053906`。
- 六平台工作流运行 `50468183487` 已完成，整体 `completed/success`。
  macOS ARM64、macOS Intel、Linux x64、Linux ARM64、Windows x64 与 Windows ARM64
  六个任务全部成功。各平台适用的后台测试与原生内核步骤通过，Windows 的两项 ACL 探针也通过。
- 条件分支按平台跳过不适用步骤。此结果不表示 Windows 运行了非 Windows 的完整测试选择，
  也不扩大为六平台真实 Magpie GUI、真实凭据或账号验证。

### 2026-12-19 · 桌面配对与正式系统凭据入口

- 继续按原版 Magpie 扩展点开发。native 页面在真实 SDK 握手后，严格校验 Wails 静态入口、
  整数端口与精确 IPv4 loopback 导航，继续通过本机一次性码配对。没有向 options 或 URL 放入令牌。
- 正式入口增加显式 `profileEnabled: true`。初始化不读取凭据，首次认证配置读取才创建或打开
  托管配置。真实 macOS 凭据提供方通过创建、新进程重开、加密备份恢复和精确删除四项检查。
  恢复副本按原设计生成独立控制身份。最终日志为 `runtime/system-keys-native-final.log`。
- 未替换的产品入口在本机原版 Magpie **0.1.6758 Web** 中，使用真实系统凭据与合成临时数据
  完成十一项检查，另通过凭据删除与不存在的读回检查。两个页面共享配置，真实宿主进程重启后
  数据保留、旧会话被拒绝、重新配对可恢复读取。日志为 `runtime/page-web-system-profile-final.log`。
- Bun 的默认 macOS 凭据访问受 HOME 影响。实验保留账户 HOME，并增加系统文件沙箱，
  拒绝其他日常用户目录文件内容访问。Magpie 的配置、缓存、数据和 agent home 全部隔离，
  vendor 账号与钥匙串发现关闭，公网请求拒绝。只访问随机创建的测试凭据，结束后精确删除。
- 产品页面与服务通过固定缓存源码的原生 Wails/WKWebView 完整实验。临时副本仅附加 DOM 驱动，
  原版 parent、SDK、Bun、服务认证与 HTTP 响应没有替换。配对、撤销、插件宿主 Restart、
  旧会话拒绝与重新配对通过，独立审计记录三次匿名或旧会话 401、三次有效读取 200。
  最终隐藏窗口日志为 `runtime/page-native-pairing-final.log`，测试后宿主、端口与 WebKit 目录清理通过。
- 原生排查先复跑历史 P0 基线，结果通过。修正静态资源与 JSON 响应的策略边界，
  CSP sandbox 只用于静态资源，JSON 接口保留独立认证、严格 CORS、nosniff 和明确响应长度。
  重启测试从终止接口 `EndHosts` 改为正式 `Restart`。早期超时及驱动错误日志全部保留，不计入通过。
- 页面请求增加覆盖 JSON 正文的十五秒超时，补充迟到响应不得替换新视图、断开后不得恢复旧显示的
  单元测试。入口校验与页面单元测试共十项，联合后台回归 **228/228**，0 失败，
  日志为 `runtime/native-profile-full-final.log`。
- 本批没有真实订阅、账号写入或供应商流量。固定源码的原生实验不等于已安装原生应用完整验收，
  其他平台 GUI 与凭据服务继续待验。下一批继续订阅与出口页面操作，项目尚未具备正式发布条件。

#### 上批提交与六平台结果

- `5d4ac23dd607f33694fa993e59b90d108987bce9` 已推送。
  六平台工作流 `50472906208` 已完成，整体 `completed/success`，六个任务均成功。
  Windows ACL 探针、各平台适用的后台测试与原生内核步骤均通过。
  仍与其他平台真实 GUI 和真实凭据验收分别记录。

### 2026-12-19 · 订阅与停用出口的页面管理

- 增加独立的管理配对权限。普通配对保持只读，`--manage` 只能通过本机私有签发端取得。
  页面不能自行升级权限。固定命令覆盖订阅增改删、代次检查的离线导入与受限抓取，
  以及停用出口创建、替换与无绑定删除。没有启动内核、调度器或账号适配器。
- 页面地址和正文提交时清空，配置保持脱敏。选择项按稳定身份保留，删除与替换需勾选确认。
  写入使用随机 ID，同实例并发相同命令共享一次执行，同 ID 不同正文拒绝。
  回执只保存在内存，重启后没有跨实例去重保证。请求失联阻止新写入，只能显式查询回执，
  无回执时先读最新配置，再由用户明确核对。不会自动重试或回滚。
- 官方已安装 Magpie **0.1.6758 Web** 的未替换产品入口、真实 macOS 凭据与合成临时配置
  完成 **15 项检查**，另通过测试凭据精确删除及不存在读回。真实写入完成后丢弃浏览器响应，
  页面只查询原回执，后台仅新增一条记录。日志为 `runtime/page-management-web-third.log`，
  结构化证据为 `runtime/page-management-web-proof.json`。
- 首轮遇到浏览器鼠标坐标问题，改用真实键盘事件并检查复选框状态。第二轮发现新状态读取后
  下拉框回到第一项，修正为按记录 ID 保持选择并补充排序变化回归。两轮失败日志保留，未计为通过。
- 最终联合后台回归 **247/247**，0 失败，见 `runtime/page-management-full-final.log`。
  固定缓存原版源码的真实 Wails/WKWebView transport-only 回归通过，见
  `runtime/page-management-native-regression.log`。没有把它扩大为已安装原生管理操作验收。
- [操作与恢复说明](docs/page-management.md)记录固定输入、权限、确认、大小限制与未知结果边界。
  下一批继续内核运行和账号适配。没有使用真实订阅、账号或流量，没有修改日常配置、系统代理或 TUN。
  仍未具备正式发布条件，也未发布版本。

#### 页面管理提交与平台结果

- 页面管理提交 `c006c6006e8d702d434b4dff76215d4b6624f51c` 已推送。
  工作流 `50474422439` 已 `completed/success`，适用后台和原生步骤通过。

### 2026-12-19 · 官方内核导入与页面运行控制

- 增加显式 `runtimeEnabled` 和独立的 `--operate` 运行配对。普通码与原有管理码不能启动内核、
  切换运行节点或启动调度器。后台目录、启动器、环境与固定官方版本仍由后台决定。
- 页面可上传并校验固定本平台官方归档，导入不选择或执行。选择内核按注册表代次检查。
  出口启停与运行切换复用既有操作层，保留 partial 与配置/运行分离，页面不能把 partial 显示成已成功。
  定时间隔保存与本宿主调度器启动分开，重启后没有隐式恢复运行。
- 新增明确停止全部自有内核并释放持有权的页面操作，等待退出后再释放本实例持有权。
  异常退出的旧持有权继续拒绝擅自接管。排队运行命令在撤销后不再开始，已开始命令可能完成，
  不做断线回滚。关闭期间不得重新附加运行器，服务依次关闭运行后台与配置。
- 官方 Magpie **0.1.6758 Web** 的未替换产品入口、真实测试凭据与已缓存官方 ARM64 内核
  完成 **20 项检查**，另通过测试凭据精确清理。日志 `runtime/page-runtime-web-second.log`，
  证据 `runtime/page-runtime-web-proof.json`。真实内核启动、运行中切换、旧实例退出、显式停用、
  定时计划与调度器启停、释放持有权后重启均通过。没有连接真实节点或发送目标请求。
- 首轮内核实际导入通过，随后专用内核 ID 校验错误拒绝版本中的点号。已修正并补回归，
  首轮失败日志保留。完整后台回归 **260/260**，0 失败，见 `runtime/page-runtime-full-final.log`。
- [页面管理说明](docs/page-management.md)补充运行权限、上传大小、清理与未知结果边界。
  已安装原生页面、正式账号 API、其他平台真实 GUI/凭据、安装卸载及发布材料继续待验。
  仍未发布可用版本，未修改日常账号、真实订阅、系统代理或 TUN。

### 2026-12-19 · 已安装原生应用页面验收与本地分发校验

- 使用已安装官方 Magpie **0.1.6758** 的原生 GUI 完成配对、订阅导入、停用出口创建/删除、
  官方内核导入、启停、显式释放持有权和断开清理。最终日志 `runtime/page-installed-native-runtime-first.log`，
  结构化证据为临时运行目录内的 `proof.json`，独立 HTTP 审计见证 10 次认证写入。测试仅使用合成数据，
  options 字节保持不变，没有真实账号、真实订阅或目标流量。详见[已安装原生验收](docs/native-installed-validation.md)。
- 新增 `scripts/package-plugin.mjs` 和 `test/package.test.mjs`。本地开发归档不含内核、profile、交接文件、
  测试目录或运行数据，包含 MIT、YAML ISC 与第三方来源说明。三项分发校验通过，归档标记为
  `development-validation-only`，不会上传或发布。许可证审计补充了实际归档边界。
- 运行控制已推送为 `e8f368a`。安装原生验证和分发校验的改动尚未提交，先继续检查账号 Management API 接入边界。


### 2026-12-19 · Management API 适配器与真实读写尝试

- 本机官方 Magpie `0.1.6758` 的正式 `GET /v1/magpie/admin/providers` 无授权探测返回 `401 admin_key_required`，原版要求具有 `admin local` 权限的网关密钥。页面配对码、Codex 登录 token 和系统凭据不能替代该授权。
- 新增 `plugin/src/magpie-admin.mjs`，接入 Codex 公开 DTO 的只读观察、完整范围指纹、目标代理保存和保存后读回。读取本机真实 DTO 后修正模型目录误作用户选择、动态字段范围、全小写代理 map 键及继承状态读回。保存只发送 `id` 和 `accountProxies`，不带模型目录、账号凭据或兄弟设置。
- 五项适配器合成测试与三项归档测试通过。全仓库联合回归 **395/395**，0 失败。第一次完整测试因沙箱不允许本机回环监听而有 121 项环境失败，经允许回环监听后重跑通过。
- 目标 用户指定的真实 Team 账号 经真实 Management API 确认唯一、active、可选。获准创建临时 `admin local` 密钥后尝试真实绑定。保存请求返回错误，但代码缺陷导致初次读回检查未运行；随后发现映射实际已写入。前文曾误判为“未改变”，已据核实结果纠正。使用 Magpie Management API 将账号恢复为 `inherit`，独立读回确认。两次临时密钥及临时文件均已删除。
- `magpie-admin.mjs` 现会在保存请求异常后先读回，只有读回值准确等于目标时才确认应用，不自动重复提交。新增模拟“写入已持久化但请求报错”的回归。适配器定向与分发测试 **9/9**，全仓库自动发现回归 **396/396**。该自动发现结果包含 `runtime/` 中旧探针副本，不能作为当前产品独立用例数。
- 真实保存返回错误的根因未定位。页面与加密绑定状态机尚未接入，不能发布。下一步在隔离 Magpie 配置复现保存响应与持久化顺序，再接入完整绑定状态机。详见[Management API 适配器](docs/magpie-management-adapter.md)。

### 2026-12-19 · 更新中断后的回归与平台修复

- 已核实更新前的七个文件仍未提交，完成复跑后提交并推送为 `3e53963`。适配器及归档测试 **9/9**，自动发现回归 **396/396**。没有重新创建管理密钥或写入真实账号。
- 六平台运行 `50490092675` 中 Linux 两项和 ARM64 macOS 通过，Windows 两项因项目许可证文本在 Git 检出时转换为 CRLF、与 npm 依赖内的 LF 许可证不同而拒绝打包。新增 `.gitattributes` 固定文本使用 LF，保留逐字节许可证校验。
- Intel macOS 的定时抓取测试失败，原测试给成功 TLS 请求和停滞请求共用 100 毫秒期限。将该合成测试期限改为 1000 毫秒，仍校验成功发布、停滞超时、旧目录保留和推迟重试，不改变产品超时默认值。本机旧测试连续十轮通过，调整后抓取、归档及适配器 **31/31**，自动发现回归 **396/396**。
- 使用明确的当前测试文件列表复跑 **295/295**，覆盖 25 个文件，日志 `runtime/resume-current-suite.log`。页面与绑定状态机接线、真实保存错误隔离复现和发布材料仍待完成，尚未发布。
- `ba7e6c6` 已推送，六平台运行 `50491623959` 六项全部成功，包含两个 Windows 的归档测试及原生内核步骤。

### 2026-12-19 · 管理适配器完整读回与请求清理

- 保存前可由 `previewProxy` 计算仅修改目标代理后的完整公开范围摘要，供持久化绑定意图使用。保存后同时比较目标值与预期摘要，兄弟账号代理或其他公开设置改变时返回冲突。空 map 与官方 DTO 的省略空 map 规则统一处理，显式 null 仍拒绝。
- 仅接受完整匹配的插件回环代理值，认证串为 43 位 Base64URL，端口 1024 至 65535。拒绝伪装的远端主机、路径、查询、片段和非法端口。重复供应商记录也拒绝。
- 请求取消或超时时会销毁自有 HTTP 请求，补充真实回环停滞服务的 socket 关闭回归。未知保存结果仍不重发，也不自动回滚。
- 适配器与归档测试 **14/14**，明确列出的当前完整回归 **300/300**，覆盖 25 个文件，日志 `runtime/resume-admin-scope-suite.log`。本批没有创建网关管理密钥或操作真实账号。真实保存错误根因仍未定位，页面接线尚未完成。

### 2026-12-19 · 隔离保存实验与后台绑定流程接线

- 完整读回修复已推送为 `a98e264`。新增[后台绑定操作](docs/binding-operations.md)，先以短期一次性引用预览，明确确认后先持久化意图再保存一次，最后严格读回确认。未知结果跨重开保留，`reconcile` 只读回。关闭会拒绝新操作并等待进行中的保存完成核对。
- 绑定与改绑仅使用 store 生成的插件回环认证。恢复支持加密保存的外部原代理或继承，单独核对身份、范围及当前插件所有权。页面不获得原代理地址、认证串或管理密钥。
- 同一 profile 的 SQLite 即时事务对同一供应商选出唯一未决写入者，其他账号在结果核对前不提交整张旧代理表。新增双句柄竞争测试。该机制不能阻止其他客户端在最终读取和保存之间修改 Magpie。
- 本机官方 Magpie **0.1.6758** 在全新临时 HOME、合成账号、正常 Web 登录、非回环出站与真实 HOME 访问被 OS 沙箱拒绝的配置中，完成四项[保存处理器实验](docs/magpie-save-isolated.md)。绑定与恢复均返回 200，独立公开读回及非目标持久设置比较通过。没有创建网关管理密钥。此前真实保存错误未复现，根因仍未知。
- 初次沙箱表达错误导致未启动，随后一轮因原版规范化合成原生账号记录而比较失败。最终采用原版持久表示重跑，未通过忽略字段掩盖差异。失败记录与验证边界均写入实验文档。
- 后台流程九项合成用例通过，明确列出的完整回归 **309/309**，26 个文件，日志 `runtime/resume-bindings-suite.log`。工作流增加该测试文件，并将打包脚本和 `.gitattributes` 变化纳入触发范围。页面、后台凭据配置、真实端到端及发布材料仍待完成，尚未发布。

### 2026-12-19 · 独立账号配对与完整 Web 账号页面

- `4912be6` 已推送，六平台运行 `50493321388` 六项全部成功。此前 `a98e264` 的运行 `50492266453` 也已成功。
- 增加独立 `accounts` 配对与 `accountsEnabled`。账号配对不能调用配置或运行命令，其他配对不能调用账号命令。私有 CLI 从受限文件读取已有管理密钥，经签发端交给后台，页面不能提交密钥或 API 地址。密钥仅留当前后台会话内存，定时过期、撤销和关闭时清理引用，插件不自动创建、持久化或撤销原版网关密钥。
- [账号页面](docs/page-accounts.md)接通读取、草稿、绑定与恢复预览、明确确认、未决只读核对和引用解除。使用中文状态，明确区分配置读回、出口健康和实际流量。账号与出口输入在操作期间锁定，账号变化清除旧显示及预览，未知或冲突不能显示为成功。
- 官方已安装 Magpie **0.1.6758 Web** 的未替换产品入口，真实 macOS profile 凭据与合成 Codex 身份完成 **15 项检查**。正式 Management API 完成绑定与恢复，浏览器丢弃绑定响应后仅查询同一回执，完整非目标持久设置不变，最后解除本地绑定。双页面、重启、凭据过滤继续通过。
- 测试仅在全新隔离配置内通过官方 CLI 创建专用管理密钥，结束后撤销、核对 ID 不存在并删除密钥文件。随机测试 profile 系统凭据精确删除并读回不存在。OS 沙箱禁止非回环出站，日常账号和文件未参与。
- 新增后台服务五项与页面三项回归，明确列出的当前完整回归 **317/317**，27 个文件，日志 `runtime/account-page-suite-final.log`。最终应用日志为 `runtime/account-page-official-web-final.log`，证据与截图为 `runtime/account-page-web-proof.json`、`runtime/account-page-web.png`。此前同流程首轮也通过，翻译状态文字后已完整复跑。
- 日常账号完整页面、已安装原生账号页面、其他平台 GUI、安装升级卸载说明和发布材料继续待验。此前真实保存错误未在隔离环境复现，原因仍未知。没有正式发布。

### 2026-12-19 · 本地归档安装、升级与移除

- 账号页面提交 `27d3a6c` 已推送，六平台运行 `50495591355` 全部成功。
- 补齐[候选版安装、原路径升级与移除说明](docs/install-upgrade-remove.md)，明确独立授权、管理密钥权限、数据与系统凭据保留、停核和未知结果恢复。发布归档的内核策略明确为不随包分发，由用户另行取得固定官方归档并显式导入，现有包已包含相应第三方来源说明。
- 本机官方 Magpie `0.1.6758` 的隔离 CLI 实验完成三个检查，首次注册已解压离线包、同一 schema 的合成开发包原路径升级保留 options 及加密 profile、停用和移除后保留用户文件与恢复数据。没有访问真实账号或网络。首轮误用包名设置本地路径插件失败，修正为完整安装路径后完整通过。
- manifest 增加所有能力默认关闭的 options 示例，不改变默认入口的无副作用行为。打包器增加包与根锁文件身份、版本一致性校验，新增回归。
- 当前明确列出的完整回归 **318/318**，27 个文件，日志 `runtime/install-guide-suite-final.log`。固定源码清单解析 **1/1**，日志 `runtime/install-guide-manifest.log`。最终安装日志和证据为 `runtime/package-install-isolated-final.log`、`runtime/package-install-proof.json`。
- 这些检查没有验证跨 schema 正式升级或其他平台真实 GUI。仍未修改正式版本号或发布。

### 2026-12-19 · 指定真实账号的后台完整验收

- 延续用户对 用户指定的真实 Team 账号 和临时 `admin local` 密钥的授权，已在本机官方 Magpie `0.1.6758` 完成真实账号的加密草稿、预览、绑定、完整公开范围读回、原代理恢复和本地引用解除。更新中断后只核对原日志及结构化证据，没有重复执行真实写入。
- 绑定到测试进程自有且拒绝请求的回环监听。预览零写入，后台绑定保存入口调用一次、恢复入口调用一次，原值 `inherit` 及完整公开供应商范围均恢复。入口计数不是独立网络抓包计数，没有发送模型请求、节点目标流量或修改系统代理与 TUN。
- 本轮随机 profile 系统凭据已精确删除并读回不存在。临时管理密钥已由官方 CLI 撤销，核对 ID 不存在并删除私有密钥文件。日志为 `runtime/live-binding-validation.log`，证据另存 `runtime/live-binding-proof.json`。
- 新增显式真实验收脚本 `test/live-binding-validation.mjs`，仅在提供已授权密钥文件和完整目标时运行，不纳入普通测试或 CI。合成回环 API 演练脚本 `test/live-binding-harness.mjs` 已确认两次保存、恢复原值及测试系统凭据清理。
- 此结果覆盖真实账号后台完整流程。真实账号页面、已安装原生账号页面和其他平台实际 GUI 仍须分别验证。此前保存报错的具体原因仍未知，本次完整流程已通过，不能继续归类为接口无法绑定。
- 更新续接后的当前测试文件列表回归 **318/318**，27 个文件，日志 `runtime/live-binding-current-suite.log`。固定源码清单解析 **1/1**，日志 `runtime/live-binding-manifest.log`。

### 2026-12-19 · 已安装原生账号页面完整验收

- 真实账号后台验收已提交并推送为 `6f0c11d`。安装说明提交 `b7f855a` 的六平台运行 `50496764006` 已全部成功。
- 新增 `test/page-installed-accounts.mjs` 及原生 DOM 驱动。已安装官方 Magpie `0.1.6758` 的真实 parent、SDK、Wails/WebView、正式 Management API 和产品账号处理器参与，临时副本仅追加驱动与审计，profile 保留真实 macOS 系统凭据提供方。
- 五项页面检查全部通过，覆盖独立账号权限、预览零写入、绑定与精确目标及完整公开范围核对、恢复原值并解除引用、断开清空。独立 HTTP 审计确认八次已认证账号命令均返回 200，三次供应商核对通过。完整非目标持久设置只排除上游保存时间后保持不变，options 原字节不变。
- 实验仅用全新隔离配置与合成身份，OS 沙箱拒绝非回环出站及日常用户文件访问。测试管理密钥已撤销、私有文件删除，随机系统凭据精确删除并读回不存在。
- 首轮通过后补齐审计次数及删除断言，完整复跑仍通过。最终日志 `runtime/page-installed-accounts-final.log`，证据 `runtime/account-page-installed-native-proof.json`，详见[原生账号页面验收](docs/native-installed-validation.md#已安装原生账号页面)。
- 真实账号完整页面、其他平台实际 GUI 与凭据服务继续待验。未修改正式版本号，未发布。公开文档将真实测试账号标识统一脱敏。

### 2026-12-19 · 六平台真实系统凭据验收接入

- 原生账号页面验收已提交为 `a9b4020`。继续使用既有随机测试项脚本，给六平台 CI 增加独立的真实系统凭据生命周期步骤。普通后台测试的替身范围保持原样。
- macOS 和 Windows 使用 runner 的系统凭据服务，Linux 在独立 D-Bus 会话和临时数据目录中启动真实 GNOME Keyring Secret Service。脚本只触及本轮随机引用，验证新进程重开、加密备份恢复和精确删除，不枚举已有凭据。
- 本机四项凭据检查复跑通过，日志 `runtime/system-keys-resume.log`，证据 `runtime/system-keys-resume-proof.json`。修改后的 YAML 已解析并核对仍为六个平台。远端新增步骤结果仍待确认，不提前计为通过。

### 2026-12-19 · 指定真实账号的已安装原生页面验收

- 给原生实验增加显式 `--live` 入口，要求完整目标、回环网关与已授权私有密钥文件。后台始终使用产品处理器与真实系统凭据，自有回环监听只拒绝请求。未知结果保留加密恢复材料，不自动重发。
- 先通过 `test/native-live-harness.mjs` 合成演练，确认两次保存和完整原状态恢复。首轮未保留完整子进程输出，改为等待流关闭后发现测试密钥路径未规范化。修正测试夹具后通过，未放宽产品路径检查。
- `test/live-native-validation.mjs` 延续已授权的真实 Team 账号及临时管理密钥，完成五项原生页面检查。独立审计确认八次账号命令和三次供应商核对。恢复后完整公开范围与开始时一致，options 字节不变。
- 外层脚本已通过官方 CLI 撤销本轮唯一管理密钥，核对 ID 不存在并删除私有文件。随机 profile 系统凭据已精确删除并读回不存在。日志 `runtime/live-native-validation-first.log`，页面与密钥清理证据为 `runtime/account-page-live-native-proof.json`、`runtime/account-page-live-native-key-proof.json`。
- 没有发送模型请求、节点目标流量或修改系统代理与 TUN。真实环境只核对公开供应商范围，完整持久文件比较由合成隔离实验覆盖。
- 重新核对原需求，产品账号适配器当前仅有 Codex，所有账号类型的目标保持不变。其他类型、其他平台真实 GUI 和发布材料继续待完成，不能将当前 Codex 验收扩大为全部功能可发布。
- 当前文件列表回归 **318/318**，27 个文件，日志 `runtime/live-native-current-suite.log`。

#### 六平台真实凭据结果

- `85f2332` 已推送，运行 `50498378730` 整体及六个任务全部成功。已读取完整日志，macOS、Linux、Windows 的 x64/ARM64 六个组合均通过真实凭据创建、新进程重开、加密备份恢复和精确删除四项检查。
- 完整日志为 `runtime/ci-system-credentials-50498378730.log`。Linux 使用真实 GNOME Keyring Secret Service，其他平台使用 runner 系统凭据服务。此结果不扩大为其他平台实际 Magpie GUI 或所有用户会话环境已验收。

### 2026-12-19 · 多类型账号产品接入与丰富配置保存修复

- 按原需求补齐供应商身份贯穿，公开读取、草稿、预览、保存、异常后读回、恢复、核对和引用解除均带原供应商 ID。相同账号文本不会串到 Codex。页面新增供应商输入，切换供应商清除旧显示与预览，操作期间锁定选择。
- 支持通过准入检查的 Codex、Claude、Gemini、Copilot、ChatGPT API、自定义及预设 API Key、认证插件 OAuth/API 身份。Key 使用公开 KeyID，插件拒绝模糊身份和自动编号槽位。区分当前登录 `active` 与启用 `on`，不再把已启用的非当前账号一律拒绝。具体限制见[账号类型矩阵](docs/account-types.md)。
- 丰富配置实验证实，旧的 `id + accountProxies` 表单会重置 `pinUpstream`、`unredacted`、`countFree`、`billing`、`unlisted` 等有效设置，尽管限额会被原版保留。严格读回能发现冲突，但事后发现不能替代写入前的正确表单。已改为重建审计过的公开编辑字段，模型选择取自 `chosen`，API Key 类另保留端点和编辑元数据，不回传目录、掩码 Key 或登录凭据。此问题在合成丰富配置中发现，未据此再次改动日常账号。
- 原版官方 Magpie `0.1.6758` 使用全新配置、合成登录、真实独立认证插件和正式 Management API 完成九个目标的绑定与恢复。非默认计费、免费标志、上游策略、限额和原代理均保留，整份非目标持久文件只排除 `edited`。测试管理密钥撤销及私有文件删除通过，OS 沙箱禁止公网及日常用户文件访问。
- 实验早期的后台探测元数据、非规范测试种子、插件异步列表与旧 DTO 清单差异均保留日志。`servedCheck` 已按官方 `v0.1.6758` 源文件 blob `3f740aec3b24b068287861ca92ffc0f710a50a9f` 核对后接纳。最终日志 `runtime/multi-account-official-final-2.log`，证据 `runtime/multi-account-official-proof.json`。
- 未替换产品入口的官方 Web 账号主链完整复跑十五项通过，仍验证丢响应查询同一回执、恢复、双页面和重启。日志 `runtime/multi-account-web-final.log`，随机系统凭据与管理密钥清理均通过。
- 新增十项多类型后台测试及一项页面供应商切换测试，当前明确选择的回归 **329/329**，28 个文件，日志 `runtime/multi-account-suite-final.log`。固定源码清单 **1/1**，日志 `runtime/multi-account-manifest.log`。六平台 CI 已加入新测试文件，新增提交的远端结果仍待确认。
- 默认能力继续关闭，版本保持 `0.1.0-dev.1`。其他平台原版 Magpie GUI、多类型逐类页面及发布材料继续待完成，未正式发布。

### 2026-12-19 · 官方原生宿主的六平台 CI 接入

- 多类型与编辑字段保留修复已提交并推送为 `6b902d8`。
- 使用官方固定 `v0.1.6758` 发布记录的六份 GUI 资产大小与 SHA-256，新增只供临时 CI 的下载和校验入口。测试只在 runner 临时目录解压或执行，不安装进用户应用目录，产品模块不包含下载路径。
- 原生账号实验增加 `--ci` 模式，其他平台只允许在 `CI=true` 的临时 runner 中使用，并要求固定 Bun。保留原版 parent、SDK、原生 WebView、正式 API 与真实系统凭据，仍以 DOM 驱动和独立 HTTP 审计验证账号页面。
- Linux 准备 GTK 3、WebKitGTK 4.1、Xvfb 和独立 D-Bus Secret Service，会在同一会话内执行真实凭据与原生账号页面。macOS 和 Windows 使用原生 runner。Windows 测试根目录使用产品私有 ACL helper，配置、WebView 用户目录与代理设置隔离。
- 本机已有安装的合成原生流程复跑通过，日志 `runtime/native-ci-generalization-local.log`。脚本语法与六平台 YAML 解析通过。远端真实原生步骤尚未执行完成，不提前标记支持。

### 2026-12-19 · 多类型逐类页面矩阵

- 在原版官方 Web、实际 parent/SDK、未替换产品入口及真实随机 profile 系统凭据下，九个合成目标逐一完成读取、加密草稿、预览零写入、确认绑定、完整恢复和本地引用解除。
- 每个目标在恢复后比较整份非目标持久设置，仍只排除 `edited`。供应商 ID、公开 KeyID、插件 OAuth/API 身份均由实际页面提交，管理密钥没有进入浏览器请求。
- 测试结束断开页面，测试管理密钥撤销及随机系统凭据精确删除通过。日志 `runtime/multi-account-page-matrix-first.log`，证据 `runtime/multi-account-page-proof.json`，已检查截图 `runtime/multi-account-page.png`。
- 多类型修复 `6b902d8` 的六平台运行 `50501685932` 已全部成功，包含新增测试和六平台真实凭据步骤。原生宿主六平台入口已推送为 `a797ba5`，运行 `50502294797` 继续待最终结果。

### 2026-12-19 · 真实内核数据链与 HTTP 入口修复

- 固定官方 Mihomo 的实际数据传输实验发现，HTTP 入口重复加入已经保存在 Reader 中的首字节，导致 `GGET`、`CCONNECT`。原合成内核仅检查认证并返回模拟响应，没有验证方法首行，因此此前绿灯未覆盖真实 HTTP 转发。
- 先增强 GET 与 CONNECT 首行断言，旧实现明确出现两项失败，再最小修复正式解析器。修复前日志 `runtime/http-method-regression-before-fix.log`，修复后五项全部通过，日志 `runtime/http-method-regression-fixed.log`。
- 新增 `test/core-forwarding-native.mjs`。两个独立运行出口、认证 HTTP/SOCKS5 节点和目标均由本机测试拥有。三种入口乘两种节点协议的六条实际传输通过，独立节点计数和目标正文均确认。HTTP 节点关闭后失败出口未绕过直连，另一出口继续传输。显式快照切换保持端口与认证，最终八次目标请求与节点三次/五次计数吻合，关闭后端口可重新绑定。
- 早期诊断副本只在忽略目录尝试调整日志，实际工厂未采用该额外参数，没有产生有效内核诊断。正式通过运行使用未修改的产品配置和固定官方程序。上游失败也可能在接受 CONNECT 后关闭隧道，测试将此类关闭按失败核对，成功场景仍要求完整正确正文。
- 本机最终日志 `runtime/core-forwarding-native-final.log`。完整回归 **330/330**，28 个文件，日志 `runtime/http-ingress-current-suite.log`。新真实传输步骤已接入六平台，远端结果待确认。没有公网、真实节点或模型请求。

#### 官方原生六平台结果

- `a797ba5` 的运行 `50502294797` 已整体成功，macOS、Linux、Windows 的 x64/ARM64 六个组合均通过固定 GUI 资产校验、实际原生账号页面、正式管理接口、随机真实系统凭据及八次账号命令审计。
- 已读取日志逐平台核对，完整日志 `runtime/ci-official-native-50502294797.log`。Linux 使用 Xvfb 的真实 WebKitGTK，Windows 使用实际原生窗口，macOS 使用实际官方应用。临时副本只追加 DOM 驱动和独立审计，产品处理器与凭据提供方保持实际实现。
- 该结果仍与多类型官方 Web 页面矩阵、指定真实账号原生流程及新增真实内核传输分别记录，未把此轮之前的内核认证步骤扩写为已验证数据传输。

### 2026-12-19 · 六平台实际离线包安装流程接入

- HTTP 入口与真实传输修复已提交为 `5c881ad`，包含六平台的实际官方内核数据传输步骤。
- 将既有离线归档安装、原路径升级和移除实验增加仅供临时 CI 使用的跨平台入口，复用已经校验的同一官方 GUI 程序，不重复下载安装应用。Windows 配置和应用数据目录、Linux/macOS 的 XDG 与 HOME 均隔离，发现与更新关闭，网络代理指向拒绝监听。
- 三项仍验证默认安装静默、同 schema 合成版本原路径升级保留 options 与加密 profile、停用移除保留用户文件和恢复数据。
- 本机隔离预跑全部通过，日志 `runtime/package-install-platform-preflight.log`。远端安装步骤待完成，不提前把本机结果扩大到其他平台。

### 2026-12-20 · 官方网关完整链路与 Windows 回归期限

- 新增显式 macOS 隔离脚本 `test/gateway-forwarding-isolated.mjs`。官方 Magpie `0.1.6758` 通过产品绑定协调器、正式账号代理映射、产品稳定入口、官方 Mihomo 和认证 HTTP 节点，向本机模拟供应商发送一次合成 completion，响应 200。独立节点及目标计数均为一。
- 节点关闭后，正式网关返回 502，模拟供应商计数没有增加。随后协调器恢复原代理并释放绑定，整份供应商持久文件只排除 `edited` 后与开始时一致。临时管理密钥撤销并核对不存在，Magpie 退出及测试端口释放通过。没有真实供应商、真实账号或公网请求。
- 保留早期失败记录。模型目录误写成编辑选择导致严格 DTO 拒绝，改为隔离目录缓存后通过。节点故障首轮被脚本 15 秒期限取消，改为关闭测试供应商原地重试并使用 60 秒等待后，确认收到真实 502。没有放宽产品准入或修改上游。详情见[官方网关验收](docs/gateway-forwarding-validation.md)。
- `1b18263` 的运行 `50504813544` 已完成，五个平台包括实际离线包安装、升级及移除均通过。Windows x64 在后台测试中失败，后续原生与安装步骤没有执行。日志定位到真实 profile 首次打开时碰到测试助手 4 秒期限，记录为 `runtime/ci-package-lifecycle-50504813544.log`。
- 只给真实 profile 集成用例的读取提供 30 秒期限，保留其他测试的 4 秒限制。该用例会执行多次 Windows 原生 ACL 检查，修改不触及产品请求超时、权限检查或断言。修正后的六平台结果待确认。
- 当前 26 个产品测试文件 **307/307**，加两份既有运行探针的完整列表 **330/330**，日志分别为 `runtime/gateway-release-current-suite.log` 和 `runtime/gateway-release-full-suite.log`。固定源码清单 **1/1**，日志 `runtime/gateway-release-manifest.log`。版本保持 `0.1.0-dev.1`，没有正式发布。

### 2026-12-20 · 首版候选归档准备

- 上批已推送为 `192374e`。其六平台运行 `50557471664` 已有五项成功，包括修正后的 Windows x64 后台、真实内核传输、真实系统凭据、官方原生账号页面及离线包安装流程。Windows ARM64 尚在运行，未提前计为通过。
- 将版本、根锁文件及包内根记录统一为 `0.1.0-rc.1`。保留 `private: true`，关闭 npm 发布。离线候选归档不依赖 npm 发布，不创建正式发行版或标签。
- 打包器识别开发和候选阶段，分别标记 `development-validation-only` 与 `release-candidate`。新增版本阶段、坏版本及 npm private 约束回归。包内加入独立使用说明，不增加内核、用户配置或运行数据。
- 更新当前验收矩阵和平台说明，移除已经有后续证据的旧待验结论，仍逐项披露公网模型请求、其他平台全部运行页面动作、异常退出恢复及跨 schema 升级等未覆盖范围。新增[首版候选说明](docs/release-notes-0.1.0.md)。
- 候选归档测试 **5/5**，本机完整回归 **331/331**，28 个文件，固定源码清单 **1/1**。日志为 `runtime/rc-package-tests.log`、`runtime/rc-full-suite.log` 和 `runtime/rc-manifest.log`。
- 官方本机隔离配置的候选包安装、原路径升级至合成 `rc.2` 和移除三项全部通过，options 与加密 profile 保留。日志 `runtime/rc-package-install-local.log`。这些仍是同 schema 实验，没有扩写成未来版本回退保证。
- 本地归档为 `runtime/release-candidate/magpie-proxy-subscription-0.1.0-rc.1-bad8dbe45e72.tgz`，248108 字节，281 个文件，SHA-256 为 `bad8dbe45e723e41fc75d25741aa1b1b3adc755cd0151122e33ad6775ce49119`。未上传发行资产。候选提交的六平台完整复跑继续待确认。

#### 候选提交六平台最终结果

- 候选准备已推送为 `71f5bf3`，运行 `50558227921` 整体及六个任务全部成功。前一提交 `192374e` 的运行 `50557471664` 也全部成功。
- 已下载并逐平台核对完整日志。macOS/Linux 各 **305** 项 CI 后台测试，Windows 各 **209** 项，均为零失败。六个平台分别通过官方内核实际数据链、节点失败且另一出口继续传输、稳定入口快照切换、四项真实系统凭据生命周期、固定官方 Magpie GUI 校验、五项原生账号页面检查及八次已认证命令独立审计。
- 每个平台另完成离线候选包实际安装、原路径升级至合成 `rc.2` 和移除三项，options、加密 profile 与用户文件保留。Windows x64 早前超时问题已在前一提交和候选提交连续两轮完整通过，没有跳过测试。
- 完整日志、元数据及提取结果分别为 `runtime/ci-rc-50558227921.log`、`runtime/ci-rc-50558227921.json` 和 `runtime/ci-rc-acceptance-extract.log`。元数据核对测试对象为完整提交 `71f5bf3ce6272593dd055fc53b2daa90c393cd2c`。
- 当前候选技术验收已完成，当前包仍为 `0.1.0-rc.1`。已请求正式 `v0.1.0` 公开发布授权，未创建标签、正式发行版或上传发行资产。支持范围与未覆盖环境仍按候选说明披露。

### 2026-12-21 · 本机页面启用与关闭状态提示修正

- 用户反馈本机打开代理订阅仍显示“当前开发版暂不提供订阅和账号管理”。只读检查确认已注册本地源码路径，但该插件条目没有 options，页面按默认关闭分支停留。原提示已过时，没有反映已经实现的功能。
- 按用户本次明确选择“启用本机管理页面及后台能力”，经官方 CLI 合并启用 `experimentalPageService`、`profileEnabled`、`runtimeEnabled` 和 `accountsEnabled`，保留端口 3477。官方命令完成后逐项读回一致，其他插件注册完整保持不变。
- 本机管理页 HTTP 200，未配对 `/api/profile` 和 `/api/state` 均返回 401。核对时没有创建业务 profile。本次没有签发配对、导入订阅、启动代理、创建管理密钥或绑定账号。
- 通过实际 Magpie 原生窗口打开代理订阅，先复现 keepAlive 页面仍持有旧关闭提示。执行原生 View → Reload 后，确认页面进入回环管理服务的“连接此页面／等待配对”，没有重启 Magpie 主进程或修改其他插件。
- 修正源码的关闭提示和标题，改为“功能尚未启用”及准确的开关、独立配对说明。连接失败另有标题，缓存旧 HTML 没有新标题标识时仍能显示正文。管理页顶部“连接实验”改为“本地管理”，已运行的服务会保留本次启动时缓存的旧标签，后续宿主重开才读取新标签。
- 本机安装现为官方 Magpie `0.1.6991`，实际界面显示 Bun `1.5.0`。本次仅确认新版页面入口、配对前拒绝和本机选项保留，不把旧版 `0.1.6758`、Bun `1.4.2` 的完整链路结论扩大到新宿主。新版真实账号写入与完整代理链路尚未验证。
- 关闭提示与归档定向回归 **12/12**，最终当前完整回归 **331/331**，28 个文件，日志 `runtime/page-disabled-copy-tests.log` 和 `runtime/page-disabled-copy-full-suite.log`。保留既有 `0.1.0-rc.1` 归档原字节与原摘要，没有将本批未重打的源码修改冒充已包含在旧归档。

### 2026-12-21 · 页面授权体验改版设计

- 用户要求重新设计配对体验。新增[页面授权体验设计](docs/superpowers/specs/2026-12-21-page-authorization-design.md)，明确将终端复制配对码、四种互斥权限和十五分钟中断视为当前产品实现选择，不将其全部归因于宿主限制。
- 推荐保留 Magpie 内嵌管理页，随插件增加仅负责本机授权确认的图形组件。用户核对数字并允许一次，各功能共用能力集合。独立浏览器管理页和合并后的命令行入口列为对比方案，当前推荐方向由设计者提出。
- 区分同一页面的后台重启恢复与页面重建。前者拟通过内存续期凭据和后台加密记录恢复，后者仍需重新图形确认。建议页面授权最长二十四小时，不承诺整个应用重启后的零确认。
- 首次账号管理拟经单独本机确认，由后台使用官方 CLI 创建专用 `admin local` 密钥，使用系统凭据保护长期保存，并提供精确撤销和失败核对。新增图形组件、长期凭据保存和会话参数均为待审核提案，没有据此创建真实密钥或扩大本机权限。
- 核对当前产品源码、固定上游缓存与官方默认分支页面消息处理器。options、iframe 消息来源、外链打开和服务路径均不能直接替代敏感操作授权。默认分支观察不扩大成本机 `0.1.6991` 已验证行为。
- 按 brainstorming 技能完成独立设计审阅，没有发现影响实施规划的重要未解问题。图形组件的平台分发、私有 IPC、匿名申请滥用、会话恢复、账号凭据生命周期和回归顺序均列入分阶段验证。
- 本批只有设计和进度文档变化，未改认证代码、版本或本机配置，未重打候选归档，也未运行产品回归。设计待用户审核，尚未进入实施。

#### 双入口复选框修订

- 用户提出同时支持两种打开方式，通过复选框选择。已将上述设计改为“在浏览器中打开管理页面”，勾选后使用独立浏览器入口，取消后使用 Magpie 内嵌入口。两者共享业务后台、订阅、出口和账号关联，分别管理页面登录。
- 移除默认增加本机图形确认程序的建议。改为首次可信初始化后使用管理密码，内嵌方式保留文档内存会话，浏览器方式单独提供“记住此浏览器”。打开位置与长期登录是两个独立选项。
- 新安装默认浏览器、已有安装保留内嵌入口以及会话期限均标为设计建议。打开方式在已登录后保存到插件自身的非秘密偏好，不通过持续写入 Magpie options 触发宿主重启。
- 明确浏览器入口需要独立于受 sandbox 限制的 Magpie 服务代理，不能只给已有地址增加新标签打开。两类 API 分开认证并检查来源、端口及 CSRF。远程 Web 不能将查看者的回环地址当作服务器，首阶段浏览器打开限定同机桌面使用。
- 首次可信初始化暂拟沿用私有 CLI 签发入口一次，之后通过密码登录。全程免终端引导仍未验证，不再保留上一稿基于图形组件的免终端体验承诺。账号管理凭据长期保存仍是待审核细节，不因双入口选择自动批准。
- 双入口修订已再次完成独立设计审阅，没有发现影响实施规划的重要未解问题。文档差异检查通过，未将设计审阅当作产品运行验证。
- 本次继续只修订设计，没有实现复选框、新登录或浏览器会话，也没有修改本机设置或公开发布。

### 2026-12-21 · 双入口实现第一批，授权基础

- 用户明确要求开始实现。新增[实施计划](docs/superpowers/plans/2026-12-21-dual-entry-implementation.md)，按可信初始化、HTTP 接线、页面入口、账号凭据和实际回归分批交付。本机未找到 writing-plans 技能，采用仓库文档格式记录计划后继续，没有扩大真实环境操作。
- 新增独立授权数据库与系统凭据命名空间，复用既有 vault 保护存储，不打开业务 profile。通过私有通道签发的一次性初始化凭据设置首个管理密码，使用 Bun 内置 Argon2id，不开放匿名首个用户注册。
- 增加密码校验并发和速率限制、能力集合、内嵌短期访问与后台重启续期、浏览器独立登录记录、绝对到期、逐会话及全部撤销、私有密码恢复，以及已认证的打开方式偏好。偏好可在重开后读取，不通过反复保存宿主 options 实现。
- 新增授权模块定向测试 **11/11**。使用精确 `./test/` 路径和允许回环监听的环境执行当前产品回归 **319/319**，27 个文件，日志 `runtime/dual-entry-foundation-canonical-suite.log`。最初沙箱内回环监听被拒绝，另一次未加 `./` 的 Bun 文件名过滤选中了历史副本，这两次均不作为正式当前回归计数。
- 六平台工作流加入新授权测试。本批尚未接到产品 HTTP 页面，旧配对和本机配置保持原样。后续继续接线，不将基础模块通过当作双入口已可用。

### 2026-12-21 · 双入口实现第二批，HTTP 与页面接线

- 第一批 `7fec761` 的六平台 CI `50711142174` 已成功。新授权模块接入页面服务，新增私有 `--setup`、`--reset-password` 入口和管理密码表单，保留旧配对兼容。
- 内嵌使用显式 Bearer 与内存续期，独立 `/browser/` 顶层页面使用 HttpOnly Cookie、准确来源与端口检查、CSRF 和禁止嵌套策略。Cookie 不进入内嵌认证，内部会话标识不能伪装成 Bearer。新会话逐条校验能力和回执所有权。
- 新增打开方式复选框和浏览器“记住此浏览器”。打开位置只在登录后保存到插件自身偏好，不反复重启宿主。初始不勾选浏览器，以保留原入口，用户选择后记住。远程 Web 继续内嵌，官方外链能力不可用时显示兼容说明和可手工打开的本机地址。
- UI 统一显示配置、运行和账号能力，不再要求新密码会话切换 scope。账号凭据向导尚未接入，因此新密码登录不会自动获得账号权限。断连只续期和读状态，不重放业务写入，新的登录不能领取旧页面回执。
- 实际浏览器测试先发现初始化时记住登录选项被父区域隐藏，已调整布局。另发现三十天期限超过 JavaScript 定时器上限，会令操作立刻取消，已限制计时器范围并新增慢 profile 打开的回归。浏览器 HTML 的响应长度变化和测试 Cookie 路径错误均保留失败日志后修正，没有隐藏失败。
- 当前产品回归 **340/340**，29 个文件，日志 `runtime/dual-entry-page-full-suite.log`。实际 Chromium 九项全部通过，日志 `runtime/page-dual-entry-browser-final.log`，证据 `runtime/dual-entry-browser-cJMFje/proof.json`，包含真实浏览器进程与服务重开、偏好共享、iframe 刷新、独立与全部退出。
- 实际浏览器中的父窗口是协议测试夹具，系统凭据由合成提供方替代，不扩大为官方 Magpie 原生窗口或新系统凭据完整验收。当前继续验证账号向导和真实宿主，不修改日常账号、代理、版本或旧候选归档，未正式发布。

### 2026-12-21 · 双入口实现第三批，账号连接向导

- 第二批已推送为 `c28de37`。新增后台固定官方 CLI 适配器、账号连接状态及页面向导。再次校验管理密码和明确确认后，创建独立随机命名密钥，限制 models 与 MCP，授予并经正式 API 验证 `admin local`，后台加密持久化。页面明确披露该权限仍包含供应商、账号和网关密钥管理。
- 创建前保存意图，失联后禁止重复创建，支持只读核对和归属明确的清理。外部撤销不自动重建，用户改名或归属不明时拒绝删除。断开要求先恢复并解除本地绑定，配置与页面登录保留。
- 连接和账号业务操作共用跨句柄 SQLite 锁，阻止绑定期间撤销恢复凭据。操作逐阶段检查会话撤销。修正只执行断开路径时业务存储的所有权，服务关闭会统一释放句柄，不在关闭时另开 profile。
- 账号、HTTP 与界面定向回归 **34/34**。随后当前产品完整回归 **355/355**，30 个文件，日志 `runtime/page-account-current-full-suite.log`。后续新增跨页面权限刷新检查将另行复跑记录。
- 实际官方 Magpie `0.1.6991`、Bun `1.4.2` 在全新配置和 HOME 中完成 CLI 创建、禁止模型与 MCP、local admin 正式 API 验证、重开及精确撤销。合成凭据实验三项通过，真实系统授权凭据实验五项通过，包含新 Bun 进程读取与精确删除。本机操作系统沙箱阻止非回环出网，不接触日常账号或系统代理。
- 新实验脚本 `test/page-account-official.mjs`。证据 `runtime/account-official-rCYtgM/proof.json` 和 `runtime/account-official-YVwjAr/proof.json`。保留旧候选包原字节，不创建正式发行版。官方原生窗口、向导真实浏览器和六平台新授权生命周期继续验证。

### 2026-12-21 · 双入口实现第四批，实际页面与系统凭据验收

- 第三批已推送为 `4f971f9`。实际 Chromium 十二项通过，增加页面向导授权、账号读取、双入口权限刷新和撤销，配置登录保留，证据 `runtime/dual-entry-browser-uqr715/proof.json`。凭据与供应商为合成适配器，浏览器进程与重启均实际执行。
- 新增独立授权命名空间的跨平台系统凭据生命周期实验，本机四项通过。六平台工作流加入新授权凭据实验及官方原生密码向导流程，后者继续复用固定 `0.1.6758` GUI 资产。
- 本机官方原生 `0.1.6991` 的密码与账号向导七项通过，独立审计八次已认证业务命令及三次完整供应商核对。合成账号恢复原代理和完整公开范围后，解除本地引用并撤销专用密钥，清理新旧测试系统凭据，options 完整不变，证据 `runtime/installed-accounts-PQpPLW/proof.json`。
- 原生首轮在初始化前发现新版 DTO 新增 `replayReasoning` 和 `socketDefault`，严格校验按预期拒绝。核对官方 v0.1.6991 对应固定提交 `cb8b362b0ee874e4c958a7531ec8baf2511c16ff` 后，仅接纳这两个布尔字段并保留完整范围校验。前者保存省略会保留，后者为派生状态，不提交保存表单。新增类型及保留回归，未知字段继续拒绝。
- 当前产品完整回归 **357/357**，30 个文件，包含打包回归，日志 `runtime/dual-entry-final-full-suite.log`。同步修正页面仍要求独立运行和账号配对的旧提示，包内文档分别说明密码向导和高级配对。
- 第二批 CI `50713904328`、第三批 CI `50716590299` 均为五个平台成功，Windows ARM64 失败。第二批为模拟内核正常启动碰到测试专用 500ms 期限，将两项 Windows 模拟实验调整为既有同类测试的 10s，保留错误及恢复断言。第三批在官方原生内核启动碰到产品默认 20s 期限，尚无充分诊断，不修改产品期限，补充仅在合成实验失败时输出的有界启动诊断并继续核对。
- 本批继续不改版本、不重打旧候选归档、不操作日常实例或真实账号、不公开发布。原生浏览器打开动作的真实用户点击和本批六平台结果继续单独验收。

### 2026-12-21 · 验收脚本收尾与真实点击范围

- 第四批已推送为 `1ed8f0e`，运行 `50717970876`。两项 Linux 任务在新系统凭据实验四项检查均成功后，保存证据时报默认 runtime 目录不存在，导致后续官方窗口流程未执行。修复证据父目录创建，并给 Linux 设置独立的 runner 临时输出路径。本机使用未创建的嵌套目录再次完成四项系统凭据检查及证据保存，日志 `runtime/page-authorization-proof-output.log`。
- 增加显式 `MPS_NATIVE_OPEN_CLICK=1` 的本机原生真实点击探针，只接受可信点击事件和官方打开成功回执。两次实验已完成此前七项流程并停在点击等待阶段。当前界面工具只能定位到日常同名 Magpie，无法准确定位并操作临时实例，因此未进行任何日常窗口点击，不能把此项计为通过。失败日志及 `ready-open.json` 保留在对应实验目录。
- 为区分实例尝试的改名副本被系统拒绝启动，没有修改签名、关闭保护或改动原版文件。指向原版的临时别名也未解决工具定位问题。所有复制品和临时别名已移除，两次结束实验的临时 Magpie 密钥清单为空，随机授权系统凭据均精确删除并读回不存在。
- 默认自动化路径继续只要求七项账号与密码流程。新增 proof 明确记录通过与失败阶段，真实点击探针保持可选，未混入六平台自动通过数量。本机固定源码声明检查另通过 **1/1**，日志 `runtime/dual-entry-final-manifest.log`。

#### 双入口六平台最终结果

- 修复提交 `aa2de90d688facf0a09cb662febc011264468556` 的运行 `50719310011` 已整体及六个任务全部成功。已逐个平台下载完整日志，核对实际执行的新密码向导、账号绑定恢复、专用密钥撤销和独立系统授权凭据实验。
- macOS/Linux 的 x64、ARM64 各 **354** 项 CI 后台测试通过，Windows x64、ARM64 各 **258** 项通过，均零失败。与本机完整产品 **357** 项的集合分别记录，不把未选用的平台用例说成已执行。
- 六个平台分别验证固定官方 Magpie `0.1.6758` GUI、旧配对五项及密码向导七项原生流程、各自八次已认证账号命令审计、真实系统凭据、实际内核传输和离线安装升级移除。Windows ARM64 此轮和前轮 `1ed8f0e` 均在保留产品 20s 默认期限下完成真实内核启动，没有通过修改产品期限或跳过该项取得成功。
- 本机原生最终复跑的七项及八次命令通过，证据 `runtime/installed-accounts-Y7rofs/proof.json`。旧候选归档 SHA-256 再核对仍为 `bad8dbe45e723e41fc75d25741aa1b1b3adc755cd0151122e33ad6775ce49119`，未将新源码冒充已包含在旧归档。
- 最终 CI 元数据、逐平台日志和核对结果位于 `runtime/ci-dual-entry-final-metadata.json`、`runtime/ci-final-*.log` 与 `runtime/ci-dual-entry-final-verification.json`。当前剩余验收缺口是原生浏览器打开的真实点击，原因和失败证据保留在上一节。没有自动重启日常实例或公开发布。

### 2026-12-21 · 显示名称、宿主交接与页面精简

- 用户明确本机 Magpie 专供测试，允许重启和验证，并反馈列表名称为 `plugin`、服务加载失败及首次说明过多。本批按这项新授权验证实际安装，不再沿用此前禁止操作此本机实例的限制。未修改真实账号绑定、初始化管理密码、创建管理密钥或开启系统代理。
- 清单补充 `magpie.name` 为“代理订阅”。固定上游 `InstalledName` 读取该字段，页面的 `page.title` 仅负责页面标题。本机原生检查最初确实读到名称 `plugin` 及 `PAGE_SERVICE_LISTEN_FAILED`，声明回归新增名称断言并通过。
- 本机 CLI 当前版本为 `0.1.7001`，实际 Bun 为 `1.5.0`。原始错误发生在 11:32:22，与日志中的新版接管网关、新旧 Magpie 并存记录同秒。旧代码丢失底层错误，无法从历史记录恢复原始 errno。当前端口起初无人监听，原值重载后恢复，多次原值重载均成功。未将这一现象写成已精确还原历史错误码。
- 服务增加仅针对 `EADDRINUSE` 的同一回环端口有界重试，最长 5 秒。持续占用仍失败，保留筛选后的错误码，其他错误立即失败，不接管占用服务、不杀进程、不改随机端口。新增真实端口释放、持续占用、权限错误及新旧 page host 的私有交接文件回归，并加入六平台流程。
- 首屏移除重复标题、常驻长说明和重复登录提示。右上角问号及“如何获取初始化码”打开原生 HTML 帮助弹窗，集中展示初始化、恢复、双入口和授权范围。保留账号管理密钥权限范围的可见确认，未隐藏操作风险和未决结果核对。维持系统字体与浅深色适配，收紧顶部留白，窄屏布局单独检查。
- Bun `1.4.2` 最终完整产品回归 **361/361**，31 个文件，日志 `runtime/plugin-ui-final-full-suite.log`。实际宿主 Bun `1.5.0` 页面服务及交接回归 **36/36**，日志 `runtime/plugin-ui-final-bun150.log`。固定上游清单及名称检查 **1/1**，日志 `runtime/plugin-ui-manifest.log`。打包回归验证新增帮助资源和监听模块均进入包，未覆盖旧候选归档。
- Chrome 实测 **15/15**，包含原有双入口十二项及帮助、键盘与焦点、375px 窄屏三项。首轮发现 Tab 可离开帮助弹窗，补充焦点循环后复验通过。截图人工检查通过，证据 `runtime/dual-entry-browser-WVqNRY/`，日志 `runtime/plugin-ui-browser-final.log`。浏览器业务与凭据使用合成后台，iframe 父窗口仍为协议夹具。
- CLI 原值设置后，后台单一监听 `127.0.0.1:3477`，匿名登录状态返回未初始化，新帮助脚本可读取。原值设置不足以证明全部资源快照已更新，后续在原生窗口发现新 HTML 与旧 CSS 并存，已通过完整重启解决，详见后续复核。首次原生检查被 Mac 锁屏阻挡，当时未计为通过。本批未改版本或正式发布。

#### 原生窗口复核与验收等待修正

- 修复批次已推送为 `cdd6769`。用户解锁后，在本机 `0.1.7001` 原生插件列表确认显示“代理订阅”，原加载错误已消失。正常退出并重开测试 Magpie 后，服务加载完整新样式，原生首屏、问号弹窗、Esc 关闭和返回问号按钮焦点均实际检查通过。没有代用户初始化密码。
- 通过原生窗口勾选浏览器入口，使用 Tab 与 Return 实际激活打开按钮，收到官方成功回执，并在系统默认 Edge 中确认 `127.0.0.1:3477/browser/` 的新管理页面。随后关闭本次打开的测试标签页，未改浏览器登录或账号配置。此前 AX 直接触发按钮被宿主的用户激活检查拒绝，不将该次尝试算作成功。此项为当前安装版的人工界面验收，未冒充六平台固定旧版的自动真实点击。
- 首批 CI `50725760473` 五个平台成功，macOS ARM64 在账号连接已清理后立即检查配置区域可见性时失败。`accept()` 发出的业务状态读取尚未完成，成功提示先于配置视图刷新完成。修正原生驱动，等待账号区隐藏且配置区恢复后再做原有严格断言，没有修改产品能力、操作结果要求或等待上限，并补充失败时的授权状态及可见性诊断。
- 实测打开后发现旧失败尝试的手动地址提示仍会保留。成功打开及切换方式时清理这段过期提示。初次设置时点击内嵌打开按钮改为聚焦初始化码，使用对应的简短提示，避免聚焦隐藏的登录密码框。新增提示清理回归。
- 后续完整产品回归 **362/362**，日志 `runtime/plugin-ui-followup-full-suite.log`。真实 Chrome **15/15** 再次通过，证据 `runtime/dual-entry-browser-VEEwLE/proof.json`。当前官方原生隔离向导 **7/7**、独立审计八次已认证账号命令通过，证据 `runtime/installed-accounts-aaRaYL/proof.json`，测试专用凭据和管理密钥已清理。以上隔离向导只使用合成账号，没有更改本机日常账号。
- 后续修复已推送为 `bafbb63fa04d569a162a0d9da0b25ff476361b4c`。最终六平台运行 `50728400133` 已整体成功，第二次运行补齐 Linux x64。该平台首次在 Ubuntu 镜像下载系统依赖时超过既有五分钟期限，尚未进入原生凭据流程。仅重跑失败任务，没有修改产品、依赖准备期限或测试断言，之后完整通过。
- 已下载并核对本次六平台实际日志。macOS/Linux 的 x64、ARM64 各 **359** 项后台测试通过，Windows x64、ARM64 各 **263** 项通过，全部零失败。六个平台均完成固定官方原生旧配对五项、密码向导七项、八次已认证账号命令审计、系统凭据和包安装生命周期检查。平台选用集合与本机完整 **362** 项分别记录。
- 最终 CI 元数据与完整日志分别为 `runtime/plugin-ui-final-ci-metadata.json`、`runtime/plugin-ui-final-ci-full.log`，失败和重跑日志保留。最终再次正常退出并重开本机 Magpie，页面完整加载最终代码和样式，保留原有未初始化密码及内嵌偏好，测试浏览器标签已关闭。本批没有正式公开发布或覆盖旧候选归档。

### 2026-12-21 · 按用户要求简化管理密码

- 用户要求允许自行设置简单密码。本批移除至少 12 个字符的限制，接受任意非空字符串，不要求大小写、数字或符号组合。保留既有 1024 字节上限及空字符拒绝，密码按原样校验，不自动去空格或改写字符。旧密码继续有效，初始化和恢复仍使用同一入口。
- 同步修改表单、帮助弹窗、错误提示和包内 README。保留密码校验存储方式、登录限速、可信初始化及账号操作确认，不将“密码可简单设置”扩大成免登录。本机仍未设置密码，没有代用户选择密码或创建真实管理密钥。
- 新增单字符数字、字母、中文、含空格及最大字节长度的设置、双入口登录与重开测试，验证空值、非字符串、超长和空字符拒绝。恢复用例改为单字符新密码，HTTP、真实 Chrome 和官方原生隔离向导统一使用合成的单字符密码。
- 完整产品回归 **364/364**，日志 `runtime/simple-password-full-suite.log`。真实 Chrome **15/15**，证据 `runtime/dual-entry-browser-G5L1wl/proof.json`。本机官方原生隔离向导 **7/7**，独立审计八次已认证账号命令通过，证据 `runtime/installed-accounts-xivyln/proof.json`。测试专用管理密钥和凭据均已清理，真实账号及系统代理保持原样。
- 推送提交 `e1a0a69e2949d948bb21b4906788cc0cee170c88` 的六平台 CI `50737723172` 全部成功。macOS/Linux x64、ARM64 各 **361/361** 项，Windows x64、ARM64 各 **265/265** 项，均零失败。六个平台原生管理密码向导和独立系统凭据检查通过，逐平台日志已保存在 `runtime/simple-password-ci-full.log`，结构化结果位于 `runtime/simple-password-ci-metadata.json`。
- 已退出并重开用户授权供测试的本机 Magpie 页面，确认显示“新管理密码”且不再标注最短长度。接口仍报告账号授权未初始化。没有替用户设置或保存任何管理密码。工作区最终状态干净。

### 2026-12-21 · 移除管理密码与首次初始化

- 按用户要求将正常管理流程改为打开即可使用，移除首次初始化码、管理密码、重复输入密码和记住登录表单。保留双入口选择、账号授权勾选、代理变更预览与确认、未决结果核对及恢复流程。帮助说明集中在右上角问号弹窗。
- 默认产品宿主启用本机访问模式。HTML 导航注入区分内嵌与浏览器入口的随机短期单次凭据，自动换取原有页面会话。凭据 60 秒有效，不进入 URL、options 或日志。内嵌继续使用内存 Bearer，浏览器使用 HttpOnly Cookie 和 CSRF。文档及资源不再向不透明来源开放 CORS 读取，匿名业务 API、错误来源及跨入口凭据继续拒绝。
- 访问边界明确变为信任能够访问本机服务的用户和程序，同机其他不可信程序不在隔离范围内。首次有效页面连接迁移旧授权状态，清除密码校验值和旧会话，保留账号专用密钥、未完成授权意图、打开偏好及业务数据。不会自动创建账号管理密钥或绑定账号。旧配对工具及兼容授权模块保留，隔离验收显式选择兼容模式。
- 页面重开会话最多保留 64 个，超出时撤销最旧会话并清理服务侧缓存与进行中的任务，避免多次刷新锁死或留下旧页面可读结果。新增初次状态读取失败时显示重新连接的回归。
- 最终完整产品回归 **377/377**，32 个文件，日志 `runtime/passwordless-final-suite.log`。官方清单检查 **1/1**，日志 `runtime/passwordless-manifest.log`。其中新增测试明确覆盖自动连接、单次与过期凭据、入口隔离、旧状态迁移、刷新会话上限、来源与 CSRF、账号确认及失效后连接。
- 真实 Chrome 最终 **17/17**，证据 `runtime/dual-entry-browser-aAYE6k/proof.json`，日志 `runtime/passwordless-final-browser.log`。包含 375px 布局、帮助焦点、两种入口自动连接、独立外部不透明来源无法读取导航凭据、共享配置与权限更新、断开全部页面和重新打开。测试凭据与业务账号均为合成。补充夹具曾在空白页创建 sandbox srcdoc 时触发 Chrome 原生 `site_instance_impl.cc` 的 `has_site_` 检查崩溃，改为独立 HTTP 页面后保留相同断言通过，诊断保存在 `runtime/passwordless-browser-diagnostic.log`。
- 本机官方 Magpie **0.1.7010** 的全新配置、合成账号原生验收 **7/7**，独立审计八次已认证账号命令及三次完整供应商核对。完成专用测试密钥创建、代理绑定、完整恢复及撤销，options 不变，测试系统凭据精确删除。证据 `runtime/installed-accounts-w0XPCD/proof.json`。独立系统授权凭据跨进程重开和精确清理另 **4/4**，日志 `runtime/passwordless-system-credentials.log`。
- 已正常退出并重开用户专供测试的本机 Magpie，实际内嵌页自动显示已连接及配置管理，没有初始化或密码表单。问号帮助、Esc 和焦点还原核对通过。勾选浏览器方式后通过 Tab 与 Return 实际打开系统 Edge，浏览器管理页同样自动连接。已关闭本次测试标签并恢复内嵌偏好，本机账号管理保持未连接，没有创建真实 admin 密钥、操作真实账号、启动代理或开启系统代理/TUN。
- 本批不改版本、不覆盖旧候选归档、不创建正式发行版。推送后继续核对六平台 CI，结果另行追加。

#### 免密码升级路径补充

- 第一批实现已推送为 `66ccce5cb1982c1f3b3096acc8cb81cf761824e7`。继续审查发现旧版保留的浏览器 Cookie 会先恢复密码时代的会话，从而绕过首次页面迁移，账号操作仍走旧密码核对。现已拒绝在本机访问模式下恢复未迁移的旧会话及其续期，页面自动领取导航凭据并迁移，不再出现需要已移除密码的状态。
- 同时覆盖同端口其他安装留下 Cookie、当前授权存储尚不存在的情况，返回未连接并允许页面自动建立首次授权，避免误报系统凭据不可用。保留已有但损坏或缺失密钥的授权记录失败处理，不通过新建凭据掩盖已有状态损坏。
- 最终完整产品回归 **379/379**，32 个文件，日志 `runtime/passwordless-migration-complete-suite.log`。新增实际 HTTP 回归验证上述两种 Cookie 路径。旧配对官方原生兼容流程另 **5/5**，八次已认证账号命令审计通过，证据 `runtime/installed-accounts-wnZLEm/proof.json`。
- 首批六平台运行 `50744326824` 已由本任务主动取消，避免与补充修复重复消耗，没有将取消记录视为验收通过。以补充修复后的提交重新执行六平台验收。

### 2026-12-21 · 按 Cockpit 截图重做两个 Tab

- 用户反馈主页面过于复杂，并明确要求仅保留「代理」「账号配置」。本批按截图的宽列表、蓝色 Tab 选中线和紧凑工具栏重做，系统浅深色适配。首页不再展示端口、供应商 ID、绑定草稿、预览码、多个低层操作区或常驻授权长说明。相关操作保留在设置、帮助及高级诊断弹窗中。
- 代理页支持搜索、添加订阅并立即更新、展开节点、更新和确认删除。从节点可直接分配账号，已运行节点可明确停用。账号页自动列出公开账号标识和当前代理，支持供应商筛选、搜索及行内更改。完整组织后缀保留，身份重复、暂停或不兼容账号显示不可修改，未放松原身份及完整公开范围检查。
- 增加严格空载荷的 `account.list` 只读命令及经过白名单投影的账号枚举，页面不会收到登录令牌、代理认证或管理密钥。账号列表只加入对应身份的本地绑定状态。丢失只读列表响应可手动刷新，不自动重发，不占用账号写入的未决恢复流程。
- 选择账号与节点后点击保存，后台通过原有操作回执和固定命令依次核对账号、复用或准备代理、启用、保留原代理、生成预览、确认保存及完整读回。新增 `proxy.create` 自动选择并探测可用本机端口，同一节点复用已有快照，创建时保持停用。探测连接立即关闭，不转发流量。账号写入失败、部分完成或结果未知会停止序列，不自动重复保存，不把内核启动视为健康检查。
- 保存会启用用户明确选中的代理，这项行为在选择弹窗说明。页面打开和账号枚举仍不会自动启动代理。首次账号连接保留明确授权确认，放入首次使用弹窗。首次内核导入后自动选择，缺内核时从代理选择弹窗直接导入并返回，不要求用户手动执行第二次激活。未自动下载内核，不修改系统代理或 TUN。
- 新增产品工作流协议测试，覆盖部分运行结果停止后续步骤、未知写入阻断后续操作和只读列表失败可刷新。加入账号列表脱敏与歧义、绑定关联及自动代理端口复用回归。完整产品回归 **387/387**，32 个文件，最终记录见 `runtime/two-tab-final-current-suite.log`。官方清单 **1/1**，日志 `runtime/two-tab-manifest.log`。打包回归覆盖新增服务资源。
- 真实 Chrome 两 Tab 验收 **19/19**，证据 `runtime/dual-entry-browser-UQPJ5Q/proof.json`。覆盖正常入口、帮助焦点、375px 布局、添加订阅、节点搜索、一次授权后账号自动展示、不支持账号禁用、首次内核导入、选账号和节点后一键保存、原代理恢复、拒绝保存后停止且不重试、重开、双入口及全局断开。内核、订阅与账号数据使用合成适配器，不将合成转发状态视为真实流量验证。
- 本机官方 Magpie `0.1.7010` 原生隔离流程 **7/7**，八次既有已认证账号命令及新增只读账号列表分别独立审计，原代理和完整公开范围恢复，测试专用管理密钥及系统凭据全部精确清理。证据 `runtime/installed-accounts-89VLfV/proof.json`。原生驱动明确检查仅两个 Tab，并等待动作可用，避免账号列表读取期间丢失点击。
- 已正常退出并重开用户专供测试的本机 Magpie，真实窗口显示代理列表首页和账号配置 Tab，首次授权弹窗及 Esc 返回核对通过。本机保持空订阅、未授权账号管理，未代用户创建真实管理密钥、读取真实账号列表、绑定账号或启动代理，保留新版首页供用户查看。
- 上批免密码提交 `abfe853c72fda343dc5a03e042eb4227989198cd` 的运行 `50744865708` 四个 macOS/Linux 任务通过，两个 Windows 任务在新测试清理目录时遇到 `EBUSY`。已定位为测试 root 清理先于其拥有的 page host 关闭，改为先关闭全部服务及授权句柄，再删除目录。没有放宽产品或测试断言。本批将重新执行六平台验收，不将前次 Windows 结果计为通过。
- 按既有约定完成一批推送一批。本批仍不改版本、不重打旧候选归档、不创建正式发行版。

### 2026-12-21 · 按 Magpie 原生风格重新组织两个 Tab

- 用户指出前一版过度照搬 Cockpit，要求保持 Magpie 视觉并结合原有功能。本批重做功能区，保留「代理」「账号配置」两个 Tab。采用中性灰、浅紫操作色和紧凑分段控件，订阅选择与节点列表共享分组容器。内核状态缩至底部，空态只保留一个添加入口，移除海军蓝、蓝色选中线及逐个展开的订阅卡片。
- 代理页改为左侧选订阅、右侧选节点。搜索跨订阅与节点，清空后恢复先前选择，键盘选择后保持焦点。补充常用订阅编辑，名称可修改，地址不回显，留空保留，替换后用户显式更新。更新和确认删除保留原后台代次检查。
- 代理运行区在有已启用或已观察运行的代理时显示，集中提供运行状态和停用确认。实际转发与期望启用分开显示。账号行补充所关联代理的运行状态，保留行内更改、供应商筛选、完整账号标识、原值恢复及不可配置账号限制。原有低层管理能力继续保留在高级诊断。
- 内嵌页通过官方 hello 和 theme 消息同步宿主颜色及浅深色，独立浏览器跟随系统。仅接收当前父窗口的白名单颜色属性，拒绝外部资源、变量引用及布局规则，未增加宿主 API 权限。同步设计说明与包内使用文档。
- 最终完整产品回归 **389/389**，32 文件，日志 `runtime/magpie-style-final-suite.log`。新增主题初始值、动态切换、错误来源、无效颜色和浏览器独立外观回归。真实 Chrome **23/23**，证据 `runtime/dual-entry-browser-1J0aui/proof.json`。覆盖双入口、订阅选择与编辑、保存地址不回显、搜索恢复、键盘焦点、两种外观、375px 已填充布局、运行区取消停用、账号保存和恢复。截图已实际查看，业务和内核继续使用合成适配器。
- 本机官方 Magpie `0.1.7010` 隔离免密码账号流程 **7/7**，证据 `runtime/installed-accounts-Ziofo5/proof.json`。旧配对兼容流程 **5/5**，证据 `runtime/installed-accounts-RjT6IX/proof.json`。两项各独立审计八次账号命令、一次账号列表和三次完整供应商核对，测试专用密钥及系统凭据精确清理，完整公开配置恢复。
- 上批推送 `9ecdcf5` 的六平台运行 `50751192408` 整体失败。五个平台旧配对驱动等待瞬时“配对成功”文案期间，新增自动账号列表已将其覆盖成“账号操作已完成”，导致阶段等待超时。macOS Intel 没有在原有总等待内提交结果。修正驱动，等待实际账号权限、配置数据及只读操作完成，仍严格检查未获得配置和运行权限。没有改产品权限、放宽原配置断言或增加等待上限。本机旧配对修正后通过，六平台须以本批重新运行结果为准，失败日志 `runtime/two-tab-ci-failures.log` 保留。
- 已正常退出并重开用户专供测试的本机 Magpie，原生窗口确认新配色、分段控件、分栏及账号页已完整加载。当前已有账号管理授权，页面只读展示五个公开账号条目，本批未新建本机真实管理密钥、修改账号代理、导入真实订阅或启动代理。返回代理首页供用户查看，不将空订阅的本机视图冒充真实节点转发验收。
- 本批继续按完成一版推送一版执行，不改版本、不覆盖旧候选归档、不创建正式发行版。

#### Magpie 风格版六平台最终结果

- 实现已推送为 `307813550abc7f0d93342333ee0423ffb192db95`。对应运行 `50755943621` 整体及六个平台全部成功，已核对精确提交和每个任务结论。
- 已下载完整日志。macOS/Linux 的 x64、ARM64 各 **386/386** 项，Windows x64、ARM64 各 **290/290** 项，全部零失败。平台选用集合与本机完整 **389/389** 项分别记录。
- 六个平台均完成固定官方 Magpie `0.1.6758` 原生旧配对五项、免密码账号流程七项，两组各八次已认证命令审计及真实系统凭据检查。上批旧配对等待失败在本轮全部通过，没有增加产品或测试的等待上限。原生内核传输、包安装升级移除亦全部通过。
- 官方清单声明和显示名称另通过 **1/1**，日志 `runtime/magpie-style-manifest.log`。最终 CI 元数据及完整日志分别保留于 `runtime/magpie-style-ci-metadata.json`、`runtime/magpie-style-ci-full.log`。
- 本机已加载本批新版界面并停在代理首页。本批完成界面和回归交付，未创建正式发行版，未验证真实订阅节点与真实账号的转发流量。

### 2026-12-21 · 内置官方内核下载与安装

- 用户明确要求增加内置下载。本批在现有内核弹窗增加「下载并安装」，自动匹配当前系统和架构的已验证 Mihomo `1.19.35`。离线导入、文件与校验信息折叠保留，维持「代理」「账号配置」两个 Tab。安装成功后自动选择内核，从账号节点选择进入时返回原选择并保留账号和节点。单纯安装不启动代理、不修改账号。
- 新增独立下载器，页面仅能提交 `{confirm:true}`，不能提供 URL、版本、路径、代理或摘要。固定官方 GitHub 起点与资产域名路径，逐跳检查公网 DNS、有效 HTTPS 证书、最多三次跳转、固定归档长度及 32 MiB 上限，校验归档摘要，再通过私有临时目录复用安装器的归档与可执行文件双重校验。保留现有运行权限、失败清理及取消机制，不改变订阅抓取策略。
- 真实原生首轮发现长 HTTP 请求提前断开，改为立即返回 202 和原操作回执，页面只读查询同一操作。正常响应结束不取消已确认接收的任务，会话撤销和宿主关闭仍会取消。失败、丢失响应或结果未知均不自动重发安装。下载期限 180 秒，页面结果等待上限 195 秒。
- 随后本机仍出现超时或下载失败。独立 Bun 进程通过普通代理环境可下载，实际 Magpie 宿主将网络配置放入 `MAGPIE_*_PROXY` 并包装全局 fetch，原下载器未识别而走直连。对照本机缓存宿主源码后补充仅判断普通及宿主代理变量是否存在，使用现有全局 fetch 网络通道，不从日志提取或复制代理凭据。直连固定已检查 IP，代理路径的实际解析由现有代理负责，两种路径均保留域名、TLS 和摘要检查。新增独立子进程回归，确认大小写宿主变量均选择包装器且请求参数不复制代理值。
- 最终完整产品回归 **410/410**，33 文件，日志 `runtime/core-download-final-410-suite.log`。新增下载器 **14/14**，日志 `runtime/core-download-magpie-transport.log`。中间一次完整运行有三项超时失败，未修改原断言或期限，连续复跑分别 **409/409** 和加入宿主兼容回归后的 **410/410** 通过，失败日志 `runtime/core-download-product-final-suite.log` 仍保留，未将失败运行计为通过。
- 真实 Chrome **25/25**，证据 `runtime/dual-entry-browser-uV1UG6/proof.json`，覆盖下载失败不安装不重试、用户主动重试、成功选择并返回、离线导入保留、双入口、主题和 375px 布局。下载、账号和业务内核为合成适配器，弹窗截图已实际检查。官方清单声明另 **1/1**，日志 `runtime/core-download-product-manifest.log`。
- 最终产品下载器在 macOS ARM64 取得真实官方归档，独立校验归档及可执行文件、四项离线配置、实际启停与切换、经合成本机 HTTP/SOCKS5 节点的真实内核转发全部通过，日志 `runtime/core-download-final-platform-native.log`。本批原生隔离账号流程此前 **7/7**，八次已认证命令审计及恢复清理通过，证据 `runtime/installed-accounts-CdNkT1/proof.json`，此项使用最终网络兼容修正前源码，未改动的账号逻辑与下载通道分别记录。
- 已正常退出并重开本机专供测试的 Magpie，使用实际宿主 Bun `1.5.0` 点击「安装内核」「下载并安装」，最后真实窗口显示「代理内核已就绪」和「已安装 · Mihomo 1.19.35」。随后通过原生驱动和 CLI 只读复核，当前安装版为 `0.1.7032`，此前沿用上下文的 `0.1.7010` 已在本条更正。保留安装结果供用户查看，未导入真实订阅、修改真实账号代理、启动本机代理或开启系统代理/TUN。本任务没有执行上游 Magpie 升级、改版本、覆盖旧候选归档或创建正式发行版。推送后核对六平台 CI，结果另行追加。

#### 内核下载版最终源码原生账号复验

- 实现已推送为 `c800254c2895af7786b2fe4e18e92333bec175c3`，对应六平台运行 `50795229381`。最终源码在本机官方 Magpie `0.1.7032` 隔离配置中再次完成 **7/7** 原生免密码账号流程，八次已认证命令、一次账号列表及三次完整供应商核对均通过。
- 原代理和完整公开范围恢复，其他已保存设置及插件 options 不变，专用测试管理密钥撤销、凭据文件和两项测试系统凭据全部精确清理。证据 `runtime/installed-accounts-MeYir3/proof.json`，日志 `runtime/core-download-final-native-accounts.log`。本次使用最终源码，补齐前述网络兼容修正后的账号回归记录，不涉及本机真实账号代理变更。

#### 内核下载版六平台最终结果

- 精确提交 `c800254c2895af7786b2fe4e18e92333bec175c3` 的运行 `50795229381` 整体及六个平台全部成功。已下载完整日志，逐项核对结论及实际执行标记，未以运行启动或部分平台通过代替完成。
- macOS/Linux 的 x64、ARM64 各 **407/407** 项，Windows x64、ARM64 各 **311/311** 项，均零失败。平台选用集合与本机完整 **410/410** 项分开记录。
- 六个平台均实际通过产品下载器取得各自平台的官方归档，独立完成归档及可执行文件校验、四项离线配置、真实内核启停与切换，以及合成本机 HTTP/SOCKS5 节点转发验证。六平台亦完成固定官方 Magpie `0.1.6758` 的旧配对和免密码原生账号流程，两组各八次已认证命令审计，系统授权凭据生命周期及包安装、原位升级、移除检查均通过。
- 元数据、完整日志及逐平台验证结果分别位于 `runtime/core-download-final-ci-metadata.json`、`runtime/core-download-final-ci-full.log`、`runtime/core-download-final-ci-verification.json`。本机已实际一键安装内核并保留结果，本批未创建正式发行版，也未将合成节点转发视为真实订阅或真实账号流量验收。

### 2026-12-21 · 修复真实 Clash 订阅获取不到节点

- 用户提供本机刚添加的订阅作为故障对象，并确认 Clash Verge 可用。只读检查发现下载已成功，失败记录为 `INVALID_CATALOG`，实际解析先因单节点字段上限报 `INVALID_DOCUMENT`。订阅包含 10 个 VLESS、9 个 Hysteria2、一个 select 分组和规则。旧代码仅接受 HTTP/SOCKS5，拒绝额外顶层配置及分组中的 `DIRECT`，这些限制共同导致整版目录未发布。页面又将具体解析异常降级为 `OPERATION_FAILED`。
- 新增 VLESS TCP、TLS、Reality 和 Hysteria2、Salamander 的规范化连接支持，接通解析、加密目录、固定快照及内核配置生成，保留 HTTP/SOCKS5 的原字节规范。按固定 Mihomo `1.19.35` 官方配置接口核对并保留 UUID、SNI、ALPN、指纹、Reality 附加布尔选项及混淆参数。未知节点选项、文件参数、外部拨号及接口注入继续拒绝，证书校验保持开启。本批未扩展 VLESS WebSocket/gRPC 或新协议 URI 列表，限制已写入包内说明。
- 完整 Clash YAML/JSON 只提取节点与分组，其他顶层规则、DNS、TUN、监听、脚本及远程提供方只检查有界 AST，不转换为运行配置、不读取文件、不请求远程资源。保留重复键、别名、锚点、标签、原型污染键、复杂度和体积检查。内置 `DIRECT`、`REJECT`、`REJECT-DROP` 分组引用保存为独立元数据，不成为可分配节点，不改变固定 `MATCH,selected`，不产生直连回退。含内置成员的目录元数据使用版本 2，读取器兼容 1 和 2，未变更数据库 schema，旧源码不能读取版本 2 目录。
- 订阅解析错误经过固定白名单保存并传给页面，失败行持续显示具体原因，已有成功目录和快照保持不变。补充下载超时、格式、协议、传输、参数及分组错误文案，未知底层异常仍不暴露地址、凭据或解析器原文。更新原有测试中预期的解析错误码，仍严格检查失败后原目录、出口和调度间隔保持不变。
- 完整产品回归 **416/416**，34 文件，日志 `runtime/modern-subscription-final-suite.log`。新增六项回归覆盖现代节点、完整配置隔离、无效选项、错误白名单、加密存储、重开、托管备份恢复及内置成员。真实 Chrome **27/27**，证据 `runtime/dual-entry-browser-3pCfKA/proof.json`，新增两种协议列表和凭据不泄露、明确错误及原目录保留场景。截图已实际检查，浏览器业务和内核使用合成适配器。
- 已安装的官方内核完成 **8/8** 合成离线配置检查，覆盖原有四项及 VLESS 明文、TLS、Reality、Hysteria2，日志 `runtime/modern-subscription-core-offline.log`。六平台原生脚本同步加入这八项，新增测试加入两个平台测试集合。
- 正常退出并重开本机测试 Magpie 后，通过真实插件页面更新原订阅，实际显示「订阅已更新」和 **19 个节点**，全部保持未启用。随后只读核对已发布当前目录，状态 `ready`、目录版本 4、错误为空，并从加密存储逐个读取该版 19 个节点生成配置，全部通过官方内核 `-t` 校验，私有临时配置已清理。证据 `runtime/modern-subscription-installed-proof.json` 及 `runtime/modern-subscription-installed-validation.log`。没有以另一次抓取的临时结果代替已发布目录验证。
- 本批未启动真实节点、修改账号绑定或系统代理/TUN，未验证真实节点连通性，不将离线校验写成连接测试。订阅 URL、节点服务器、UUID、密码及私钥不进入提交或诊断输出。仍不改版本、不覆盖旧候选归档、不创建正式发行版，完成后推送并核对六平台 CI。

#### 真实订阅兼容修复六平台最终结果

- 修复已推送为 `1673f2ee828dc49b13731d936cdc62710f2aaf36`。对应运行 `50827247059` 整体和六个平台全部成功，已核对精确提交并下载完整日志。
- macOS/Linux 的 x64、ARM64 各 **413/413** 项，Windows x64、ARM64 各 **317/317** 项，均零失败，与本机完整 **416/416** 项分别记录。最终本地复跑日志 `runtime/modern-subscription-delivery-suite.log`，浏览器 **27/27** 的原有证据保持不变。
- 六个平台均通过产品下载器、真实官方归档及可执行文件校验、**8/8** 离线配置检查。新增四项实际覆盖 VLESS 明文、TLS、Reality 及 Hysteria2，保留原有真实 HTTP/SOCKS5 合成本机转发、切换和端口释放验证。没有将合成配置或原有 HTTP/SOCKS5 流量验证说成真实 VLESS/Hysteria2 节点连通性测试。
- 六个平台的固定官方 Magpie `0.1.6758` 原生旧配对和免密码账号流程、两组各八次已认证命令审计、系统授权凭据清理及插件安装升级移除均通过。本机实际显示 19 个节点的宿主另经 CLI 确认是 Magpie `0.1.7032`，实际 Bun 为 `1.5.0`。
- 最终元数据、完整日志及逐平台核对结果保留为 `runtime/modern-subscription-ci-metadata.json`、`runtime/modern-subscription-ci-full.log` 和 `runtime/modern-subscription-ci-verification.json`。本机当前已保存目录的 **19/19** 离线检查、状态 `ready`、错误为空、启用出口数 0 的证据见 `runtime/modern-subscription-installed-proof.json`。已完成修复和验证，未创建正式发行版。

### 2026-12-22 · 节点测速、真实连接验证与紧凑列表

- 用户已自行启用「美西2」，要求能判断可用性、增加测速，以及改善节点过多时的展示。保留 Magpie 主题与两个 Tab，节点行收紧至约 39 像素，节点和订阅区域分别限高滚动。新增分组筛选、延迟与名称排序、测试通过和未测试筛选，并与原搜索组合使用。长名称悬停可查看，测试刷新保留节点滚动位置。
- 新增固定 `node.test`、`exit.test` 操作。前者用只读节点配置接口和独立临时官方内核，不创建保存出口，不更改账号绑定。后者从已运行出口的实际入口测试。固定 HTTPS 站点、证书验证与 204 响应检查，结果不含凭据，区分运行观察和网络测试。每次网络最多十秒，整个单节点操作三十五秒触发取消，关闭等待资源清理。
- 批量按点击时的当前筛选逐个执行，显示进度，可停止后续测试。结果仅留后台内存，按节点修订或出口代数隔离，十分钟后标为「上次」。毫秒数包含连接与 TLS 握手，不表示下载带宽或模型业务可用。解释放入问号帮助，详情见 `docs/node-testing.md`。
- 完整产品回归 **425/425**，35 文件，日志 `runtime/node-test-suite-final.log`。新增针对性测试 **20/20**，日志 `runtime/node-test-focused.log`。隔离 Chrome 验收 **31/31**，覆盖 120 节点、单测、失败、筛选、排序、滚动、取消、更新隔离、双入口与移动端，证据 `runtime/dual-entry-browser-eybbpv/proof.json`。最终交互小修后另次浏览器证据以追加结果为准。
- 已用本机固定官方 Mihomo `1.19.35` 完成 HTTP/SOCKS5 真实合成转发，以及独立节点测速过程中的实际转发验证。两条原有运行出口和保存配置保持不变，日志 `runtime/node-test-native.log`。此合成检查未代替真实订阅测试。
- 本机 Magpie 重新加载后，实际插件窗口点击「测试连接」，「美西2」当前入口通过固定 HTTPS 检测，耗时 **1392 ms**。随后从真实页面批量测试当前目录 **19/19** 节点，全部通过，范围 **529–1468 ms**。已运行出口仍为同一 ID、同一端口、代数 2，运行状态正常。脱敏只读结果保留为 `runtime/node-test-installed-status.json`，本批未执行账号写操作或模型请求，未修改系统代理或 TUN。
- 重载过程中遇到遗留运行占用记录。已先退出测试应用，核实插件宿主及其官方内核均不存在，再完整改名保留该 execution 目录，未删除占用记录或恢复材料。之后恢复原有「美西2」出口，订阅与账号绑定保持不变。此为本次测试维护，未实现异常退出自动接管。维护证据 `runtime/node-test-runtime-recovery.json`。
- 保持候选版本与旧候选归档不变，未创建正式发行版。完成此版后提交推送，再核对六平台 CI。

#### 测速与紧凑列表版最终验证

- 实现提交 `db7d004126b6925ec4a923fbb4686589abcfdf16` 已推送，对应六平台运行 `50941398451` 全部成功。macOS、Linux 的 x64 和 ARM64 主回归各 **416/416**，Windows x64 和 ARM64 主回归各 **320/320**，另有六平台新增测速测试各 **6/6**。
- 已逐平台读取完整日志，确认官方内核的原 HTTP/SOCKS5 实际转发、临时节点测速的隔离转发、失败不绕行及原出口状态保持检查全部通过。各平台原生账号、系统凭据和包生命周期检查均随工作流完成。证据 `runtime/node-test-ci-metadata.json`、`runtime/node-test-ci-full.log`、`runtime/node-test-ci-verification.json`。
- 最终提交的隔离 Chrome 验收再次 **31/31**，证据 `runtime/dual-entry-browser-8iqDiZ/proof.json`，日志 `runtime/node-test-browser-delivery.log`。本机原生窗口另核对了批量结果、真实节点延迟排序和账号页当前代理延迟显示，未修改账号配置，保留同一「美西2」运行。
- 最后一次额外重载请求被自动审批拒绝，理由是重置正在运行的真实代理可能中断连接。没有重试或换通道执行该重置，保留当前可用代理与已测结果。当前窗口已包含测速、筛选排序和紧凑列表，最后的筛选焦点、过期提示自动更新及提示标点微调已写入源码，通过最终浏览器验收，待下次正常重载生效。
- 未变更候选版本，未覆盖旧归档，未创建正式发行版。

### 2026-12-22 · 修复 AnyTLS 链接订阅无法导入

- 新增订阅保存的错误为 `INVALID_URI`。通过标准系统凭据接口只读获取该订阅，确认下载正常，内容是单层 Base64 包装的 **83 条 AnyTLS URI**，全部使用 `type=tcp`、`insecure=0`、`fp=chrome`。旧 URI 解析器仅支持 HTTP/SOCKS5，且把不支持的协议混为链接格式错误。
- 按固定 Mihomo `v1.19.35` 的 `adapter/outbound/anytls.go`、`common/convert/converter.go` 和 AnyTLS 项目的 `docs/uri_scheme.md` 核对基础配置与 URI 格式，补齐 AnyTLS YAML/JSON、原始与单层 Base64 URI 的规范化、加密存储、固定出口及临时测速配置。支持默认 443 端口、IPv6、编码密码和名称、SNI、ALPN、客户端指纹及 TCP 参数，拒绝未知或重复参数、无效编码和跳过证书校验。未扩展 VLESS/Hysteria2 URI 或高级 AnyTLS 配置。
- 进一步检查发现实际 83 条中只有 **81 个唯一连接**。URI 列表在每条记录完成严格校验后合并相同的规范化连接，保留首次名称，避免重复连接导致整条订阅发布失败。输入条数仍独立计数并保留 5000 条上限，后续非法重复条目不能绕过校验。Clash YAML/JSON 的分组和重复身份规则不变，HTTP/SOCKS5 原有规范字节及节点标识不变。
- 新增 `UNSUPPORTED_URI_PROTOCOL` 安全错误码，页面明确区分 URI 协议未支持与链接格式损坏，同时更新支持范围说明。失败仍保留原目录和出口快照，不回显地址、密码或底层解析文本。
- 最终完整回归 **431/431**，35 文件，日志 `runtime/anytls-suite-final.log`。隔离 Chrome **33/33**，新增 83 节点 AnyTLS 展示、滚动、凭据不泄露，以及未支持 URI 协议报错时保留原目录，证据 `runtime/dual-entry-browser-ycHwMY/proof.json`。固定官方内核合成离线配置检查扩展为 **9/9**，包含 AnyTLS，日志 `runtime/anytls-core-offline.log`。
- 真实订阅经新解析器合并为 **81/81** 唯一节点，全部通过已校验官方内核离线配置检查，证据 `runtime/anytls-live-offline-proof.json`。用户明确授权本机 Magpie 可随意重载测试后，已退出应用、核实插件宿主与内核退出，并完整保留遗留执行目录，不删除未知恢复材料。
- 重新打开本机 Magpie 后，在真实插件页面选择该订阅并点击「更新」，确认显示「订阅已更新」和 **81 个 AnyTLS 节点**。通过正式操作恢复原「美西2」出口，保持原 ID、端口、代数和账号绑定，原出口 HTTPS 检测通过 **807 ms**。抽测新订阅前三个 AnyTLS 节点，**3/3** 真实 HTTPS 检测通过，分别 **1975、1756、3022 ms**。其余节点仅完成离线检查，未把抽测写成全部连通性验证。证据 `runtime/anytls-installed-proof.json`。
- 本批未执行账号写操作、模型请求或系统代理/TUN 修改，未新建管理密钥。保持版本与旧候选归档不变，不创建正式发行版。提交推送后核对六平台 CI，结果另行追加。

#### AnyTLS 订阅修复最终验证

- 修复提交 `0edb33e51ca026d0422049995b7f0b11d1135218` 已推送，六平台运行 `50946859851` 整体及全部任务成功。等待命令曾因 GitHub API 连接超时退出，随后重新读取同一运行，确认最终成功，没有重跑或修改测试断言。
- macOS、Linux 的 x64 和 ARM64 主回归各 **422/422**，Windows x64 和 ARM64 各 **326/326**，另外六个平台的独立节点测速测试各 **6/6**。这些平台选用集合与本机完整 **431/431** 项分别记录。
- 已逐平台核对完整日志，确认 AnyTLS URI 解析、重复连接合并、官方归档与可执行文件校验、包含 AnyTLS 的 **9/9** 离线配置检查全部实际执行。原有 HTTP/SOCKS5 合成本机转发、独立测速转发、失败不绕行、保留原出口及端口释放验证全部通过。
- 六平台固定官方 Magpie 的旧配对与免密码原生账号流程、两组各八次已认证命令审计、配置恢复、专用授权撤销、系统凭据清理及插件安装升级移除检查均通过。元数据、完整日志和逐平台验证结果分别位于 `runtime/anytls-ci-metadata.json`、`runtime/anytls-ci-full.log`、`runtime/anytls-ci-verification.json`。
- 最后从本机实际窗口读取状态，确认新订阅仍显示 **81 个 AnyTLS 节点**、前三个节点已有 HTTPS 通过记录，原「美西2」运行中且检测通过 **807 ms**。保留该订阅页面供查看，账号绑定未改动。其余节点仅通过离线检查，未声称全部联网可用，本批未创建正式发行版。

### 2026-12-22 · 部分导入与订阅级连接测试

- 用户要求改善订阅兼容性，并明确将「测试连接」放在订阅区域，检测当前订阅的节点。真实导入、手动更新、定时刷新统一使用逐节点兼容导入，可用节点保留，不支持或参数无效的节点跳过，YAML、JSON 和 URI 中相同规范连接合并并保留首次名称。严格解析入口仍可显式用于整份校验，真实产品路径已由新集成测试覆盖。
- 手选分组中重复连接的别名映射到保留节点。无效、歧义、循环或被跳过成员的引用移除，不支持的策略组和空组忽略，其他有效分组及成员保留。未实现的自动策略不会变成实际路由或私自选第一个节点。本批未新增其他节点协议或 VLESS WebSocket/gRPC 支持。
- 订阅下新增默认折叠的导入详情，展示原始数、导入数、跳过数、重复数及固定原因，最多列前 100 项但保留准确总数。报告随目录加密保存，并经过目录摘要及页面白名单投影，重开和备份恢复后保留。仅有报告的目录使用元数据版本 3，兼容读取旧版本 1、2 和无元数据目录，数据库 schema 不变。旧源码不能读取版本 3 目录，回退说明见 `docs/partial-import.md`。
- 结构损坏、重复键、别名、标签、危险键、复杂度或数量超限仍拒绝整次更新。全部节点不可用时保留旧目录和旧报告。更新不会修改已分配账号或既有出口快照，新增回归验证部分更新后原出口的材料保持不变。
- 「测试连接」移至订阅标题旁，检测当前订阅全部节点且不受列表筛选影响。原筛选批量测试另标为「测试筛选节点」。运行区仅保留运行状态和停用，账号页另标「验证账号代理」。测试期间可切换订阅，进度仅显示在所属订阅下，结果按原来源及修订保存。修复窄屏隐藏整个筛选与测试工具栏的问题，保持 Magpie 主题和两个 Tab。
- 本轮核实本机 Clash Verge `2.6.0` 及其 `unified-delay: true`，并读取对应官方标签 `src/services/delay.ts` 和固定 Mihomo `v1.19.35` 的 `adapter/adapter.go`。Clash Verge 使用内核延迟接口、分组目标、最多十路并发和超时重试，统一延迟会尝试第二次 HEAD 请求并优先使用其耗时。本插件本轮仍保留一次完整 HTTPS 检测、固定 Google 204 目标、十秒网络上限和逐节点批量执行，首次建连与 TLS 计入延迟，临时内核启动不计入。帮助及 `docs/node-testing.md` 已说明两种数值不能直接比较，未修改 Clash Verge 配置或降低证书校验。
- 最终完整产品回归 **437/437**，35 文件，日志 `runtime/partial-import-suite-final.log`。新增六项测试覆盖混合格式、跳过原因、别名及歧义分组、结构与数量边界、100 项展示上限、加密报告重开、备份恢复及旧快照保留。沙箱首轮回环测试被系统拒绝，允许临时回环监听后完整通过，未据此判断产品端口冲突。
- 隔离 Chrome 最终验收 **35/35**，证据 `runtime/dual-entry-browser-kKG6sD/proof.json`，日志 `runtime/partial-import-browser-delivery.log`。实际核对了部分导入及移动端截图，两订阅和运行代理并存时仅测所选来源、忽略列表筛选、切换进度不串订阅，以及账号验证不额外写配置。合成后端的可控延迟与真实转发验证分开记录。
- 已按用户明确授权平滑停止测试应用的代理、退出并核实旧插件宿主和内核全部退出，完整保留原执行目录，再打开本机 Magpie。通过正式操作恢复同一「美西2」，出口 ID、端口、代数、保存配置和账号绑定不变。维护证据 `runtime/partial-import-graceful-reset.json`、`runtime/partial-import-runtime-recovery.json` 和 `runtime/partial-import-restored.json`。未实现异常退出自动恢复，未删除未知锁或恢复材料。
- 从真实窗口点击第一条订阅的「测试连接」，实际 **19/19** 节点通过 HTTPS 检测。切换到第二条订阅时仍显示独立的未测试状态，更新该订阅后显示原始 **83** 条、导入 **81** 个及合并 **2** 个重复连接。第二条订阅已从真实页面启动完整批量检测，最终结果另行追加。本批无账号写入、模型请求或系统代理/TUN 修改，不改候选版本、不覆盖旧归档、不创建正式发行版。

#### 部分导入与订阅测试最终验证

- 实现提交 `77169366288417ca070ad0c558eb42d5afd91d2e` 已推送，六平台运行 `50965716450` 最终整体成功。macOS、Linux 的 x64、ARM64 主回归各 **428/428**，Windows x64、ARM64 各 **332/332**，另有每个平台的独立节点测试 **6/6**，均零失败。
- 首轮 Windows x64 已通过主回归、官方内核下载校验、**9/9** 离线配置及转发测试，随后固定官方 Magpie 在创建 WebView2 控制器时超时退出，原生页面未产生结果。保留首轮完整日志及独立 Windows 日志，未将该轮原生验收计为通过。其他五个平台首轮完成后，只重跑 Windows x64，在新运行器上原源码和原断言全部通过，未调整等待时间或削弱测试。
- 最终逐平台核对部分导入、重复别名、分组修剪、报告备份恢复、官方归档和可执行文件校验、**9/9** 离线配置、独立测速真实合成本机转发、失败不绕行、两组原生账号命令审计、配置恢复、专用凭据清理和包安装升级移除均实际完成。最终元数据、完整日志及断言结果分别为 `runtime/partial-import-ci-metadata.json`、`runtime/partial-import-ci-full.log`、`runtime/partial-import-ci-verification.json`。首轮证据另存 `runtime/partial-import-ci-first-metadata.json`、`runtime/partial-import-ci-first-full.log` 和 `runtime/partial-import-ci-windows-x64-first.log`。
- 本机第二条订阅完整 **81/81** 节点均已检测，首轮 **60 通过、21 未通过**，21 项均返回 `TEST_TLS_FAILED`。没有将这些结果写成全部可用，也没有用重新导入或离线配置通过代替连通性结果。原生窗口已显示对应的完成数量及独立导入详情，证据 `runtime/partial-import-installed-proof.json`。第一条订阅的 **19/19** 结果独立保留。
- 对第二条订阅前三个失败节点另做固定 Google 与 Cloudflare HTTPS 对照。一个节点复测两站均通过，另外两个两站均在 TLS 阶段收到 `ECONNRESET`，证书校验保持开启。此项独立复测未覆盖页面首轮结果，不据此推断其余失败节点原因，证据 `runtime/partial-import-target-comparison.json`。
- 只读核实 Clash Verge 实际内核同为 `v1.19.35`。它当前加载的节点中没有与这批失败节点同名的条目，因此没有进行同节点的 Clash Verge 数值对照，也未改动其订阅或当前策略组选择，证据 `runtime/partial-import-clash-comparison.json`。关于两工具测速口径的说明以已核对的对应官方源码及本机统一延迟设置为依据。
- 最终原「美西2」仍在转发，保存的出口 ID、端口、代数及账号绑定不变，账号写入与模型请求均为 0。保留真实订阅页面和首轮测试结果供用户查看。本批未补齐所有协议或自动策略能力，未创建正式发行版。

### 2026-12-22 · 改为 Mihomo 统一延迟测速

- 用户确认采用此前核对的 Cockpit 规则。订阅节点改用独立临时官方 Mihomo `1.19.35` 的 `/proxies/selected/delay`，开启 `unified-delay`，显示内核返回的毫秒数。首次成功后再发一次 HEAD，第二次成功时采用第二次耗时。默认目标为 Google HTTP 204 地址，当前分组有合法 `url` 时使用该地址，不额外强制响应 204。内核测速八秒、控制请求八点五秒，整个节点十秒后取消并等待清理，不自动重试失败节点。普通账号运行配置仍关闭控制接口。
- 每个临时内核的控制接口仅绑定 IPv4 回环，使用独立随机秘密，与代理认证分开。本机控制请求固定直连该端口，不继承环境代理，不跟随重定向。限制响应体 8 KiB，只接受 1 至 65535 的整数延迟，底层响应和测试 URL 不回显。临时控制端口刚启动时仅对尚未受理的连接拒绝等待就绪，不重放已受理测速。保留账号行「验证账号代理」的首次 HTTPS 证书与 204 响应检查，两种结果及帮助说明分开。
- 增加固定 `node.batch`，每批最多三个同来源、同修订且不重复的节点，后台所有单节点调用共享三条串行通道。原操作回执机制保持，每批完成后再发后续批次，停止后等待当前最多三项完成。失败批次会先等待其他已启动任务清理，再返回错误。结果按节点、目录修订及分组上下文隔离，整订阅测试采用默认目标且不受筛选影响。结果缓存上限在完成时收敛，避免并发完成突破上限。
- 既有 select 分组的测试地址随目录加密保存。后台验证同来源、同修订及成员可达，页面不能提交任意 URL。查询参数不展示，地址不进入公开页面视图。带地址的目录使用元数据版本 4，兼容旧 1、2、3 及无元数据目录，数据库 schema 不变。旧源码无法读取版本 4，旧目录未保留的分组地址在下次更新订阅时导入。未增加自动选路、故障切换或负载均衡。
- 完整产品回归 **448/448**，35 文件，日志 `runtime/unified-delay-suite-verified.log`。聚焦最终 **49/49**，日志 `runtime/unified-delay-focused-final.log`。首轮回环监听受到沙箱限制，获准使用回环后通过。新增备份用例两次因测试代码误用现有备份 API 失败，已按实际签名和目录参数修正，未修改产品备份实现或降低断言。两份失败完整运行均保留，未计为通过。
- 隔离 Chrome **36/36**，证据 `runtime/dual-entry-browser-6XlDsp/proof.json`，覆盖三路并发、停止、分组上下文、订阅范围及账号验证独立，日志 `runtime/unified-delay-browser-first.log`。本项业务内核为合成适配器。已缓存官方内核另完成 **9/9** 离线配置检查、真实 HTTP/SOCKS5 合成转发及真实控制接口统一延迟，每节点实际收到两次 HEAD，原两个出口和保存配置保持不变，日志 `runtime/unified-delay-native-first.log`。六平台原生脚本同步加入两次 HEAD 验证。
- 已按既有明确授权平滑停止测试 Magpie 的代理、退出宿主，核实旧宿主及内核退出，完整保留原执行目录，再重开加载新实现并恢复原「美西2」。原出口 ID、端口、代数与保存配置不变。开发热重载曾使一次只读测速回执丢失，页面按既有流程查询和核对后重新明确启动，没有自动重放操作。恢复和维护证据为 `runtime/unified-delay-graceful-reset.json`、`runtime/unified-delay-runtime-recovery.json`、`runtime/unified-delay-restored.json`。
- 真实原生页面最终完成两条订阅，第一条 **19/19** 统一延迟通过，第二条 **81/81** 已测、**62 通过、19 未通过**，失败中 `TEST_CONNECTION_FAILED` 九项、`TEST_TIMEOUT` 十项。保存脱敏结果为 `runtime/unified-delay-installed-proof.json`。原代理继续转发，账号写入与模型请求均为 0，未修改系统代理或 TUN。未拿本轮 HTTP 目标与旧 HTTPS 首次连接数值直接比较，未声称所有节点可用。
- 本批没有升级候选版本、覆盖旧归档或创建正式发行版。完成实现后推送并核对精确提交的六平台 CI，结果另行追加。

#### 统一延迟 CI 收尾

- 精确提交 `7a3c824c576feac5abf1a49eda4d7d99af5f5386` 的六平台运行 `50976120597` 已完成，六项任务均为 success。核对结果位于 `/private/tmp/mps-unified-delay-ci.json`。
- 更正本机恢复记录的验证范围。此前一份恢复脚本对空运行列表使用 `every`，可能将空列表误计为转发正常，已改为要求运行记录数量与已启用出口数量一致。真实两订阅测量统计单独保留于 `runtime/unified-delay-measurement-proof.json`。重启后的运行状态曾再次丢失，开发热重载是否相关尚待实测，不能把该恢复证明作为持续运行保证。

### 2026-12-22 · 订阅自动命名

- 新订阅名称留空时，成功发布目录后读取有界的 `profile-title` 明文或 Base64 UTF-8 标题，其次读取 Content-Disposition 的 UTF-8 文件名。无有效元数据时保留域名，不回显原始响应头、订阅地址或查询凭据。原 fetcher 默认仍返回 Buffer，仅后台请求元数据时返回受控对象。
- 手动名称不随刷新覆盖，编辑清空名称可恢复自动获取。旧名称默认保留，避免无法区分历史域名占位与手动命名时误覆盖。名称与目录在同一事务发布，旧修订、下载失败与并发手动改名均有独立验证。
- 数据库升级至 schema 8，旧版本不能直接打开，自动命名标记随现有加密备份保留。原生宿主重载与真实订阅标题检查随默认代理一版统一进行，当前未声称本机已加载。
- 完整回归 **452/452**，36 文件，最终日志 `/private/tmp/mps-naming-suite-final.log`。首轮仅固定公开 DTO 的旧预期少了新增布尔字段，已更新断言后重跑通过，首轮失败日志保留。另补自动命名的加密备份恢复专项 **3/3**，日志 `/private/tmp/mps-naming-backup.log`。
- 隔离 Chrome 现有双入口完整流程 **36/36**，证据 `runtime/dual-entry-browser-CbHRZ5/proof.json`，本项使用合成后台，不代表真实订阅响应必然含标题。

#### 订阅命名版 CI

- 命名版实现提交 `0b187e01eaa98577801b0b804b098a5fe11a5ff3` 已推送。六平台运行 `50986772566` 完成并整体成功，精确提交结果 `/private/tmp/mps-naming-ci.json`。旧名称继续保留，未自动推断用户历史命名意图。

### 2026-12-22 · 默认代理

- 已按用户明确选择实现未单独指定代理账号的默认值，沿用 Magpie 原生账号、供应商与全局代理层次，保留模型专用规则。账号配置 Tab 顶部选择已保存代理或订阅节点，先启用内核，再通过官方固定 CLI 写入 `settings.proxy` 并读回。无逐账号保存、模型请求或系统代理/TUN 修改，无需新增管理密钥。全局值也影响继承它的插件下载和更新，页面确认与帮助均说明。
- 加密保存首次启用前的原值，支持切换、恢复、外部更改核对与保留外部设置解除。意图先持久化再单次写入，丢失回执只核对。当前和未决目标出口均保护，页面与后台都拒绝误停用。操作代数解除后持续递增，避免旧页面确认作用于新一轮默认代理。数据库升级至 schema 10，备份恢复标记需要明确核对，不自动写原生设置或启动出口。
- 本机官方 CLI 在隔离配置中验证读取、带认证值写入、空值写入与原值恢复，供应商配置和其他原生设置保持不变。日志 `/private/tmp/mps-default-native-final.log`。固定旧版六平台原生 GUI 验证不能替代这项新 CLI 的原生跨平台验收，旧版不支持时显示不可用并支持重新检测。
- 完整回归最终 **469/469**，37 文件，日志 `/private/tmp/mps-default-suite-delivery.log`。前次专项中回环监听因沙箱限制失败，未计为产品失败或通过，随后授权回环的完整回归通过。默认代理专项包含未决切换双出口保护、过时代数、配置目录核对、默认命令白名单、账号与供应商优先级和加密备份隔离。
- 最终隔离 Chrome **39/39**，证据 `runtime/dual-entry-browser-lwU1b8/proof.json`，包含自动命名与手动名称保留、从订阅选择默认节点、原账号代理不变、375px 移动端、正常后台重启只读恢复和原全局值恢复。业务内核及账号数据为合成适配器，真实本机验证单独记录。
- 离线打包检查已在 `/private/tmp/mps-default-package` 生成新的独立验证包，原候选版本与旧归档保持不变。当前未创建正式发行版。
- 已知边界如实保留。CLI 的设置值只支持命令行参数，本机可观察进程参数的主体可能短暂看到回环认证值，产品不记录或回显该输出。原生 CLI 不提供条件写入，外部并发仍存在最后读取后的覆盖窗口。宿主异常退出或强制重载留下的运行租约不自动接管，因此正常后台恢复通过不等于强制退出后自动恢复已完成。详见 `docs/default-proxy.md`。

#### 本机真实验收与失败切换补充

- 默认代理实现提交 `af8dea492419634ca10f715420c7f68eaeeaf8e5` 已推送，六平台运行 `50990433687` 已触发。读取时 Linux 双架构与 macOS x64 已成功，Windows 双架构执行中，macOS ARM64 排队，不能将当前快照计为全部通过。最终结果以该运行后续状态为准。
- 本机完成平滑排空、退出并确认旧宿主和内核全部结束，再完整改名保留旧 execution 目录。重新启动后恢复原出口 ID、端口、代数及账号绑定，严格要求运行记录数量非零且等于已启用出口数，全部为 forwarding。维护证据 `/private/tmp/mps-default-runtime-recovery.json`，配置快照 `/private/tmp/mps-default-installed-before.json`。
- 通过正式页面操作临时将原「美西2」设为默认，官方 CLI 读回认证回环入口与端口一致，实际 HTTPS 检测通过 **1367 ms**。随后恢复原生默认值，默认管理回到未启用，原出口继续运行。完整供应商文件和账号绑定表的摘要前后相同，未调用账号保存或模型接口。脱敏证明 `/private/tmp/mps-default-installed-proof.json`。原生窗口已核对默认代理选择区、原账号独立代理、运行中与 1367 ms 显示。
- 现有两条订阅仍为域名占位名，已核实与各自地址的 hostname 一致后，通过正式编辑改为自动命名并更新。两条均 ready，更新后的名称仍为原域名，未虚构服务方名称。出口快照及账号配置保持不变，手动名称未作推断修改。证明 `/private/tmp/mps-naming-installed-proof.json`。
- 复核新增两种失败路径。原默认代理切换或恢复的 CLI 已结束，但读回仍是原管理值时，撤销本地未生效意图，保留原默认值并明确报未生效，不重复写入。宿主中断留下的同类意图在启动时仍保持待核对，用户明确核对后可以保留当前管理值继续使用，避免状态卡住。没有新增自动回滚。
- 补充后的完整回归 **471/471**，37 文件，日志 `/private/tmp/mps-default-suite-complete.log`。最终隔离 Chrome 再次 **39/39**，证据 `runtime/dual-entry-browser-u8zJaI/proof.json`，日志 `/private/tmp/mps-default-browser-delivery.log`。异常强制重载后的自动运行占用接管仍未实现，真实退出前后恢复与已明确授权的维护步骤分别记录，不据此宣称正式发布验收已全部完成。

#### 远端转发失败与正常关闭修复

- 默认代理首版运行 `50990433687` 的五个平台任务成功，macOS ARM64 因运行器容量在排队约十五分钟后取消，未进入测试，该轮整体未通过。补充提交 `5b088c217b2baf365f7e6dce0c390dee27c6cdbd` 的运行 `50992229453` 中，macOS ARM64 已实际启动，主回归通过，随后原生转发检查在临时节点流量的成功断言失败。保留完整日志 `/private/tmp/mps-default-ci-macos-arm-first.log`，没有将排队取消或断言失败计为通过。
- 原生失败时，合成目标已经收到请求，原两个出口仍保持运行，临时转发接收方未通过完整响应检查。继续核查发现原 HTTP/SOCKS5 入口在上游正常关闭时直接销毁客户端，可能丢弃尚未写完的响应。用慢写入 Duplex 独立复现，旧实现在预期 55 字节时只收到 0 字节。
- 两种入口共用同一转发收尾函数。上游异常关闭继续销毁连接，正常关闭改为 `end()` 排空已排队的写入，客户端断开仍关闭其上游。未改变认证、连接超时、失败拒绝或测速期限，没有通过增加重试或削弱断言处理失败。
- 新增两项 HTTP/SOCKS5 慢接收端测试，在旧源码上均失败，证据 `/private/tmp/mps-proxy-drain-before.log`。修复后入口专项 **7/7**，独立复现收到完整 **55/55** 字节。完整回归 **473/473**，37 文件，日志 `/private/tmp/mps-proxy-drain-suite.log`。
- 固定官方 Mihomo `1.19.35` 再次通过 **9/9** 离线配置、六种 HTTP/SOCKS5 真实合成本机转发、独立节点转发、每节点两次 HEAD 的统一延迟、上游失败拒绝、原出口保持和同端口快照切换。日志 `/private/tmp/mps-proxy-drain-native.log`。原生失败断言另增加原因输出，成功标准保持不变。修复提交后再次核对六平台结果。

#### 默认代理、自动命名与响应收尾最终交付

- 最终实现提交 `94ff573a82461c883ce1bdfb651abec8ec5c4ed0` 已推送，六平台运行 `50995947568` 整体及全部任务 success。macOS、Linux 的 x64/ARM64 主回归各 **457/457**，Windows x64/ARM64 主回归各 **359/359**，六个平台的独立节点测试各 **13/13**，均零失败。本机完整集合另为 **473/473**，没有混用不同测试集合的计数。
- 已下载完整日志并逐平台断言新增 HTTP/SOCKS5 慢写入用例、原六种真实内核转发、临时节点隔离转发、每节点两次 HEAD 的统一延迟、上游失败拒绝、原出口保持及同端口快照切换均实际执行。元数据 `/private/tmp/mps-proxy-drain-ci-final.json`、完整日志 `/private/tmp/mps-proxy-drain-ci-full.log`、逐平台断言 `/private/tmp/mps-proxy-drain-ci-verification.json`。两次旧运行的取消和断言失败记录保持原样，没有通过重试掩盖旧失败。
- 最终本机 Magpie 加载相同源码后再次临时设置默认代理、原生读回、实际 HTTPS 检测及原值恢复，**1113 ms** 通过。证明 `/private/tmp/mps-default-installed-proof.json` 当前保留这一最终轮结果，前文 1367 ms 为首轮观察。供应商文件及账号绑定摘要前后相同，账号写入和测试发起的模型请求均为 0。原出口的 ID、端口、代数、保存配置保持不变。
- 最后只读检查要求已启用数 **1**、运行记录数 **1**、forwarding 数 **1**，未对空列表使用真值断言。原生窗口已刷新并显示独立账号代理运行中及上次 1113 ms，默认代理区保持未启用，供用户自行选择长期默认节点。两条现有订阅自动命名已启用，更新后仍显示域名，没有伪造机场名称。
- 旧候选版本与归档保持不变，未创建正式发行版。Magpie 宿主退出或强制重载留下的租约自动恢复仍有限制，新的六平台通过没有代替该恢复能力，也没有代替新版默认设置 CLI 的全部平台原生验收。对应边界和本机命令参数可见性已写入 `docs/default-proxy.md`。

### 2026-12-22 · 默认代理入口归入代理页

- 默认代理整块设置移至「代理」Tab，位于代理运行区下方、订阅与节点区上方。保持原有 Magpie 主题和两个 Tab，不添加重复入口。「账号配置」继续显示账号独立代理和默认继承状态，选择、恢复、核对及冲突处理逻辑保持原样。帮助、README 和停用保护提示同步更新。
- 本机检查额外发现，重新打开页面后默认节点下拉框会保留空占位，即使默认代理已运行。修正首次渲染回显，已有非空选择仍保留，不触发任何原生设置写入。
- 最终完整回归 **473/473**，37 文件，日志 `/private/tmp/mps-default-placement-suite-final.log`。隔离 Chrome **41/41**，证据 `runtime/dual-entry-browser-QU5DDd/proof.json`，日志 `/private/tmp/mps-default-placement-browser.log`。覆盖唯一入口和区块顺序、设为默认、停用保护、独立账号保留、恢复账号后的默认继承、375px 布局、正常后台重启后默认节点回显及恢复原值。业务内核和账号使用合成适配器。
- 本机在修改前发现用户已启用「美西2」默认代理，维护脚本原先要求未启用的断言拒绝继续，未执行 reset 或修改默认值。随后按既有专用测试授权退出宿主，确认旧宿主及内核均结束，再完整改名保留 execution 目录后重开。最终原生窗口确认新入口、默认节点回显、独立账号与默认继承显示，已启用出口、运行记录及 forwarding 均为 **1**，默认记录 active 且无待核对。未调用账号保存、未发起模型请求、未改系统代理或 TUN。本次没有更改异常退出租约接管机制，也没有创建正式发行版。

### 2026-12-22 · 共享测速内核与持续补位

- 按用户确认将节点测速改为“一次测速启动一个独立临时 Mihomo，整批复用”。同一批最多加载 5000 个同来源、同修订且不重复的节点，后台为每个节点生成唯一内部名称，直接调用对应 `/proxies/probe-N/delay`，不切换选中组，不复用账号转发内核。单节点测速也走同一批次实现。
- 批次内最多 10 路并发，某节点完成后立即补上下一个。单节点保留八秒内核期限、八点五秒控制请求期限和十秒取消保护。每个结果通过原操作回执的增量查询逐项显示，页面每 200ms 查询一次。停止操作先等待后台确认原请求已受理，再取消原操作，核对操作所有者和运行权限。连接丢失保留已有结果及未决回执，不自动重发。
- 账号运行内核与账号验证逻辑没有复用或改动。测速配置固定订阅修订快照，刷新订阅不会替换正在测速的材料。内核启动失败、材料校验失败或共享内核退出会停止该批次，不自动重启或切换账号出口。清理不能证明完成时保留执行目录和运行租约。
- 新增 `docs/shared-node-testing.md`，同步更新节点测速帮助、README 和 `docs/node-testing.md`。界面文案改为“停止测速”和“最多同时测试 10 个节点”。
- 完整产品回归 **489/489**，38 文件，日志 `/private/tmp/mps-shared-suite-final.log`。新增共享测速专项覆盖多节点配置、唯一名称、固定快照、十路补位、单节点超时、取消、内核退出、共享上限、回执增量、所有者校验、停止竞态和清理失败。
- 固定官方 Mihomo `1.19.35` 真实合成节点验收通过。两个不同协议节点共用一个测速内核，分别完成两次 HEAD，坏节点失败时同批好节点仍成功，账号转发、端口、凭据和保存配置不变。日志 `/private/tmp/mps-shared-native-final.log`。
- 隔离 Chrome 双入口验收通过，证据 `runtime/dual-entry-browser-Fk6L11/proof.json`，覆盖 10 路并发、慢首节点期间快节点先显示、停止、分组、搜索、滚动、移动端、账号独立验证和默认代理流程。真实本机 81 节点订阅验收完成，**81 项，60 通过，21 失败，总耗时 32671 ms，首个结果 1321 ms，观察到测速内核数 1**。原出口仍为 1 项且 forwarding，默认代理继续 active，账号绑定、供应商配置和原生默认值摘要均未变化，账号写入和模型请求为 0。证明 `/private/tmp/mps-shared-installed-proof.json`。
- 本批未修改系统代理或 TUN，没有发送模型请求，没有创建正式发行版。新版共享测速需要在 CI 完成后再决定是否升级候选版本。

### 2026-12-23 · 已绑定账号出口的启动恢复

- 用户指出重新进入后已绑定代理显示未运行。后台原先仅恢复默认代理，缺少已确认账号绑定出口的恢复。新增事务内的后台查询，仅返回仍启用、绑定已确认、无需核对且接受值仍为插件管理值的出口。草稿、未决、冲突、恢复副本待核对、已恢复原设置、主动停用及接受外部代理的记录均不会触发启动。
- 启动恢复与运行操作共用串行队列。默认代理及多个账号共享出口时，每轮恢复只尝试一次，失败不会重复启动该出口，也不阻止其他绑定出口。正式 `runtime.reset` 在排空后执行同一恢复流程。保留绑定、端口、节点快照及启用状态，不写账号或原生代理设置。
- 实现分两次提交，`a08338d` 加入恢复入口，`e35514b` 补齐事务快照、外部代理排除、串行化、同出口失败去重、重置恢复及回归。最终完整产品集合 **494/494**、38 文件通过，日志 `/private/tmp/mps-startup-suite.log`。最初未获回环权限的 `bun test` 还递归执行了旧 spikes，共 599 项并出现监听失败，该次失败没有计为通过。后续在允许回环的环境明确执行产品测试集合并全部通过。
- 本机正式只读接口确认原故障同时涉及 `RUNTIME_OWNER_UNAVAILABLE`，旧 execution 占用记录来自此前运行。按用户已授权的专用测试维护范围，核对确切 Magpie 进程和插件内核状态后完整改名保留目录，未删除未知恢复材料。相关记录 `/private/tmp/mps-startup-maintenance.json`。首次重开看到运行成功后，独立复核又发现宿主替换和同类占用失败，因此未把首次窗口观察算作持续恢复通过。
- 源码稳定后，通过正式 `runtime.reset` 恢复同一出口，严格确认已启用数、运行记录数和 forwarding 数均为 **1**，默认代理 active 且 running。原账号绑定表、完整供应商文件、原生 settings 文件及出口配置摘要均不变。实际 HTTPS 检测通过 **973 ms**，账号写入和模型请求均为 0，未修改系统代理或 TUN。证明 `/private/tmp/mps-startup-installed-proof.json`。
- 当前本机应用重启后已是 Magpie **0.1.7053**，账号页对新版公开数据触发兼容性保护，出现无法读取和禁用修改。代理恢复与真实 HTTPS 验证通过不能替代该新版账号页面的兼容验收。宿主异常退出遗留租约仍不会自动接管，本批没有宣称这个限制已消除，也没有创建正式发行版。精确实现提交的六平台运行 `51270695841` 已排队，最终结果需另行核对。

### 2026-12-23 · 账号读取与修改分别验证

- 针对新版字段导致全部账号「无法读取」，将列表读取与修改准入分开。读取只依赖可确认的供应商身份、账号身份与代理配置。无关新增字段、非空模型选择、迁移标记和暂停状态不再隐藏可确认的代理类型。修改继续执行已审计字段、模型和身份限制，未满足条件时显示「仅查看」，身份或代理无法确认时显示「状态待核对」。
- 核对官方 `v0.1.7053` 的 `internal/gui/providers.go`，确认 `streamOnly` 为布尔字段且保存省略时保留原值。允许布尔值进入已审计读取范围，保存表单继续省略它。完整范围比较与保存后读回仍覆盖该字段，没有复制任意 DTO、掩码密钥或新增秘密。
- 后台通过独立私有列表将当前代理与本地绑定的已确认值逐项比较。只有身份唯一、配置值一致时，页面才显示绑定代理名称及内核运行状态。外部改动后显示实际代理类型与差异提示，避免旧绑定继续冒充当前配置。完整代理值不会进入公开列表。
- 完整产品回归 **501/501**、38 文件，日志 `/private/tmp/mps-compat-suite.log`。聚焦账号适配、类型与绑定 **42/42**，日志 `/private/tmp/mps-compat-focused.log`。新增未来字段、布尔真值与假值保存恢复、异常类型、完整读回冲突、暂停、重复身份、独立供应商、外部变动与脱敏检查。
- 隔离 Chrome 双入口验收 **44/44**，证据 `runtime/dual-entry-browser-pNCEAc/proof.json`，日志 `/private/tmp/mps-compat-browser.log`。新增只读账号保留当前代理和运行状态、禁止更改但保留独立连通性验证、外部代理变化后移除旧运行展示及恢复已支持格式。业务账号和内核均为合成环境。
- 本机官方 Magpie **0.1.7053** 原生窗口已加载新实现，五个账号均能读取。Codex 与 Gemini 可更改，其余三个账号因既有状态或迁移限制保持只读。实际绑定匹配「美西2」，运行与 forwarding 均为 1，默认代理继续 active。HTTPS 检测 **819 ms** 通过，账号绑定、供应商文件、原生默认设置及出口配置摘要前后相同。账号保存和模型请求均为 0，未修改系统代理或 TUN。证明 `/private/tmp/mps-compat-installed-proof.json`。
- 本机重载前存在 `RUNTIME_OWNER_UNAVAILABLE`，完整保留旧 execution 目录后重开。宿主随后再次替换并出现旧占用，未将首次窗口状态作为持续恢复证明。确认没有插件内核后再次完整保留运行材料，通过正式 `runtime.reset` 恢复同一出口，恢复证据 `/private/tmp/mps-compat-recovery.json`。本批没有实现异常退出的租约自动接管，也没有创建正式发行版。
- 策略与边界记录于 `docs/account-compatibility.md`。完成实现后推送并核对精确提交的 CI，结果另行追加。

#### 账号兼容优化交付核对

- 实现提交 `360656b10fe9fc5ae11bee0bac56b2a362719655` 已推送。本机后续两次独立复核继续确认五个账号可读、原绑定匹配、唯一出口 forwarding、默认代理 running，HTTPS 检测分别 **434 ms** 与 **428 ms**。供应商、绑定、原生设置与出口配置均保持原值。`/private/tmp/mps-compat-installed-proof.json` 当前保留最后一轮结果。
- 精确提交运行 `51280616576` 首轮 Linux x64/ARM64、Windows x64/ARM64 全部通过。两个 macOS 任务在测试开始前被取消，GitHub 注解为未获取托管运行器，并提示 macOS ARM64 容量限制。该轮整体 failure，没有计为六平台通过。
- 仅重跑未完成任务后，macOS x64 已通过。第二轮最新状态为五个平台通过、macOS ARM64 仍在排队，不能计为六平台最终通过。运行与逐任务元数据分别保存在 `/private/tmp/mps-compat-ci-run.json`、`/private/tmp/mps-compat-ci-jobs.json`。本机 macOS ARM64 回归和原生验证单独记录，未替代远端尚未执行的项目。

### 2026-12-23 · 测速结果分色与核对说明

- 核对本机 Clash Verge **2.6.0** 及对应官方 `v2.6.0` 的 `src/services/delay.ts`，采用其颜色分档。小于 **250 ms** 为绿色，**250–399 ms** 使用 Magpie 主题色，**400 ms** 起为橙色，失败与超时为红色。字体、布局和基础配色继续跟随 Magpie，测速算法、目标、期限与并发规则均未改变。
- 节点测速和账号 HTTPS 验证共用显示规则。未测试和测试中显示灰色，重测时清除旧结果的颜色。批次中已经完成的结果保持正常文字对比度，不因按钮暂时禁用而变淡。仍保留毫秒值、错误文字及历史时间提示，不依赖颜色单独表达状态。
- 默认代理「核对」按钮增加悬停说明，明确会重新读取原生设置、确认保存结果，配置匹配时尝试恢复内核。账号行核对用于确认上次保存结果，不重放保存。详细说明与分色规则放入问号帮助，未添加主页面长说明或改变核对行为。
- 完整产品回归 **501/501**、38 文件，日志 `/private/tmp/mps-latency-colors-suite.log`。隔离 Chrome 双入口 **46/46**，证据 `runtime/dual-entry-browser-MmCiPh/proof.json`，日志 `/private/tmp/mps-latency-colors-browser.log`。覆盖 **249/250/399/400 ms** 边界、1200 ms 成功仍为橙色、超时、未测试、重测、批次禁用可读性和账号结果。深浅主题的四种结果文字均通过至少 **4.5∶1** 对比度检查，截图保存在该证据目录。
- 本机后台会在启动时缓存页面资源，普通前端刷新不足以加载此次更改。按专用测试授权退出 Magpie，确认宿主及插件内核退出后完整保留旧 execution 目录再启动。原生窗口确认新悬停说明与实际分色，后台返回脚本和样式的摘要与源码一致。第一条订阅 **19/19** 通过，第二条 **81 项、79 通过、2 未通过**，共 100 项中绿色 **59**、主题色 **34**、橙色 **5**、失败 **2**。这些结果表示当时 URLTest 连通情况，没有将失败项算作可用。
- 独立核对唯一原出口仍 forwarding、默认代理 active/running，原账号绑定、完整供应商文件、原生默认设置与出口配置均保持不变。原出口 HTTPS 验证 **451 ms** 通过，账号写入和模型请求为 0，未改系统代理或 TUN。证明 `/private/tmp/mps-latency-colors-installed-proof.json`，重载保留记录 `/private/tmp/mps-latency-colors-maintenance.json`。本批未更改异常退出的占用接管规则，未升级版本或创建正式发行版。


### 2026-12-23 · 异常退出自动恢复与订阅变化提示

- 用户明确选择这两项改造。运行持有权改为固定 `runtime.lock.sqlite` 的 SQLite `BEGIN IMMEDIATE` 系统文件锁，保留稳定 inode。v2 owner 在锁释放后完整改名保存再建立新记录，不按 PID、时间或端口推断旧持有者。旧运行器中断先撤销入口、取消检查并终止自己的活动句柄，再放开系统锁。新运行器继续只恢复已启用且确认的账号或默认出口，保持公开端口、固定快照和认证。
- 未知或 v1 运行记录、额外文件、损坏数据库和权限异常继续拒绝自动接管。旧内核工作材料保留，不按磁盘 PID 清理进程。若宿主未回收子树，可能残留旧私有内核，新运行器只使用新内部端口及认证。后台重新启动恢复没有扩成内核持续重试或自动换出口。
- 订阅读取视图增加固定快照与最新成功目录比较，区分改名、同名连接变化、多同名候选、节点移除及地址更改后等待更新。订阅详情按需展开受影响代理、账号绑定数及默认引用，匹配绑定的账号行提供跳转。刷新订阅本身不切换出口。同名仅提供待确认候选。
- 新增“查看并更新”弹窗，默认不确认。运行出口复用现有预检、同端口切换和失败恢复，停用出口只替换保存快照。端口、账号绑定、出口认证和原生默认值保持不变。弹窗期间目录或出口变化时撤销旧确认、加载最新候选，拒绝过期操作，未增加自动重放。
- 最终完整产品回归 **516/516**，40 文件，日志 `/private/tmp/mps-recovery-suite-final.log`。专项覆盖 SIGKILL 释放、双进程争抢仅一方获锁、旧记录保留、同进程中断、未知文件拒绝、通知脱敏、引用不变、候选过期和默认设置不重写。初轮专项有一处空目录错误码预期偏差，修正为实际 `INVALID_NODE_COUNT` 后重跑通过，初轮日志保留。
- 最终隔离 Chrome **49/49**，证据 `runtime/dual-entry-browser-hrqy7x/proof.json`，日志 `/private/tmp/mps-recovery-browser-delivery.log`。覆盖改名跳转、默认关闭的复选确认、后台更新撤销确认、歧义手选、移除、原账号配置逐字节不变及 375px 弹窗。初轮歧义样本仍保留原连接，因此产品正确判为无变化，已修改合成样本为两个不同新连接后完整重跑。业务运行器为合成适配器。
- 固定官方宿主与缓存官方 Mihomo 的 macOS ARM64 集成通过正常关闭、options replacement、SIGKILL 宿主及终结宿主路径，替换实例可以重新取得系统锁并启动同一端口，455 个上游宿主、进程树及模块文件摘要不变。日志 `/private/tmp/mps-recovery-host.log`。官方内核认证启停、同端口切换、HTTP/SOCKS5 的六条合成转发链、单个共享测速内核和失败拒绝再次通过，日志 `/private/tmp/mps-recovery-native.log`。
- 本机测试 Magpie 原先停留在 v1 `RUNTIME_OWNER_UNAVAILABLE`。按既有测试专用授权退出宿主，确认本插件后台及内核全部结束后完整保留旧 execution 目录，完成一次 v1 升级迁移，证据 `/private/tmp/mps-recovery-migration.json`。此后强制 SIGKILL 确切插件后台，保留 Magpie 主进程，通过应用插件导航重建后台，原出口自动恢复，新 owner 不同且旧记录保留，只有一个真实转发内核。没有再移动 execution 或执行人工 runtime.reset，证据 `/private/tmp/mps-recovery-forced-exit.json`。
- 最终再次正常退出并启动测试 Magpie，原出口继续自行恢复。最新 JS/CSS 与仓库一致，五个账号可读，原账号绑定匹配，默认代理 active/running，实际 HTTPS 检测 **417 ms** 通过。绑定表、供应商文件、原生设置和出口配置摘要前后相同，账号写入及模型请求为 0，未改系统代理或 TUN。证明 `/private/tmp/mps-recovery-installed-proof.json`。未改真实订阅材料来制造节点变化。
- 六平台工作流加入两组新专项。远端状态须在实现推送后单独核对，本机结果没有代替跨平台验收。保留当前候选包版本，本次没有创建正式发行版。

## 2026-12-23 · rc.2 发布准备

- 用户要求准备发布相关事项。本轮选择新候选 `0.1.0-rc.2`，同步 manifest 与 lock，保留四个能力默认关闭，不创建公开标签或发行版。
- 发现旧提交 `b512b94` 六平台 CI `51297027947` 失败。修复运行锁连接生命周期并扩大故意挂起的测试请求期限，提交 `f08967a`，六平台 CI `51312715992` 全部通过。没有跳过失败断言。
- 更新用户入口说明、包内独立 README、安装升级卸载、发布说明、隐私权限、许可边界和检查表。旧页面配对文档及 rc.1 验收标为历史证据。
- 保留并检查工作区已有免责声明、三张演示截图及生成脚本，虚构数据和模拟测速标识随材料保留。没有将已有素材描述成本轮重新生成。
- 本机产品 516 项通过，打包 5 项通过，官方 Magpie 0.1.7178 隔离 CLI 三项通过。新归档两次字节相同，296 文件逐项摘要一致。详见 `docs/release-validation-rc.2.md`。
- 最终候选提交的跨平台验证与浏览器回归继续执行，结果后补。

### rc.2 最终发布准备结果

- 最终候选提交 `4c8722e6c1312f687b97524f2b6f063ce4f3c187` 的六平台 CI `51345141715` 第二次运行全部成功。macOS 26 ARM64 首轮因运行器容量未取得任务而取消，单独重跑后通过。
- 额外手动工作流 `51349451799` 在官方 macOS 15 ARM64 检出同一 SHA，通过架构检查、516 项产品测试、真实内核、真实系统凭据、官方原生账号页面及包生命周期。手动入口固定候选 SHA，不改变产品源码。
- 本机在候选提交重新完成 516/516 产品回归、49/49 双入口浏览器、真实内核合成传输及固定宿主正常关闭/替换/强杀/EndHosts，455 个缓存源码及模块文件摘要未变。
- 归档 `magpie-proxy-subscription-0.1.0-rc.2-543495b4033c.tgz`，315621 字节、296 文件，完整 SHA-256 `543495b4033cebe5bf288f4714b1c2e6c876b9ff4b894210e385e39e36e6c4f8`。文档及 CI 入口补充不改变包内文件，重建核对摘要。
- 发布材料和本地候选验收已完成。没有公开标签、Release 或上传发行资产，当前仍为候选版本。后续正式 0.1.0 需同步版本、构建规则和说明后重新验包。

## 2026-12-23 · 自动发布工作流

- 用户要求增加自动发布。新增 `release.yml`，只在版本标签 push 后公开发布，手动运行完整演练且跳过发布 job。未创建或推送公开标签。
- 增加版本、锁文件及版本化说明校验，稳定版与 rc 构建支持。复用六平台工作流，发布默认使用官方 macOS 15 ARM64，保留架构及全部测试。
- 两次可复现构建，Actions 产物按不可变 ID 下载并对照同源重建，发布草稿后下载校验，再公开及读回。只为发布 job 授予 contents write。
- 匹配草稿可在明确重跑时补缺失资产，无 clobber；已公开版本仅核对，冲突拒绝覆盖。标签移动、未知写入、摘要不符均有专项断言。
- 已通过本机初轮完整产品 529 项和发布专项，官方 actionlint 1.7.12 静态检查通过。增加中断及远程字节检查后继续最终回归，GitHub 无发布演练结果后补。

- 首次实现 `8871ca2` 的主 CI `51355117748` 六平台全部通过，532 项本机产品测试通过。演练 `51355117890` 的 macOS 15 ARM64 因容量未分配而取消，重跑仍在等待。只读实际 GitHub 适配器探测通过，0 次写入。
- 调整发布默认 ARM64 为主 CI 已通过的 macOS 26，手动演练提供 15/26 选择。构建与验证并行，公开发布继续依赖两者成功。发布工作流改动加入常规 CI 路径过滤。旧演练停止后重新验证。

- 演练 `51361438970` 完成构建、上传及按 ID 下载复核。本机跨系统下载比对发现 gzip OS 字节不同，tar 内容 1523200 字节完全一致，macOS 头为 19、Linux 为 3。此前对摘要一致的判断过早，已明确纠正。
- 构建器统一 gzip OS 为 RFC 1952 的 255，加入固定压缩样本，旧包保留。22 项打包和发布测试通过，重新推送并执行最终无发布演练。

### 自动发布最终结果

- 实现提交 `abbf7a13ff634b60e47979906737d5d7927dcb4a`，主 CI `51363276106` 六平台全部通过。最终演练 `51363289722` 第三次执行整体 success，六个平台、版本预检、并行构建、上传及 ID 下载复核成功，publish 按手动事件规则 skipped。容量取消后仅重跑未执行的 macOS 任务，保留已有成功结果。
- 本机完整产品 533/533、发布与打包专项 22/22、actionlint 1.7.12 通过。真实 GitHub 只读适配器探测通过。
- Linux Actions 规范化归档下载到 macOS 并对照同一源重新构建成功。新归档 `magpie-proxy-subscription-0.1.0-rc.2-4aa6f8a0b0c5.tgz`，315621 字节，SHA-256 `4aa6f8a0b0c5e0077f3a66410b4b0957bc2d006fb4a5bd614623552e343d4530`。旧准备包保留，包内文件未变。
- 未推送版本标签、未创建真实草稿或公开 Release。演练前后标签集未变，实际发行版仍为 0。写入路径用模拟适配器测试，首次真实公开发版尚未执行。
- 完整操作与边界见 `docs/automatic-release.md`，执行证据与中间失败记录见 `docs/automatic-release-validation.md`，原始日志位于 `runtime/automatic-release-validation/`。

## 2026-12-24 · rc.2 已预发布与 npm 接入方案

- 用户明确允许创建标签。已在 `2243a9019ce50492a0782ee1f35fe6ad503ce5b0` 创建并推送注释标签 `v0.1.0-rc.2`，触发首次真实发布。
- 工作流 `51465120258` 的版本预检、构建、六平台校验和 publish job 全部成功。GitHub Release 已公开为 prerelease，未设 Latest，未升级为稳定版。
- 从公开 Release 再下载 `.tgz` 与 `.sha256`，核对归档 315621 字节，SHA-256 `4aa6f8a0b0c5e0077f3a66410b4b0957bc2d006fb4a5bd614623552e343d4530`，与演练产物一致。远程标签解引用仍指向上述提交。
- npm 仅做官方文档、包名 registry 和本机安装命令调查，执行 dry-run 打包。当前包名查询返回 404，本机 Magpie 支持 npm 安装入口。尚未登录或发布 npm，保留 `private: true`。
- 新增 `docs/npm-publishing.md`，建议一次 npm 账号配置后，通过 OIDC 让版本标签自动发布，rc 使用 next，稳定版使用 latest。需要同步修改包元数据、构建私有断言并完成 npm 包的隔离安装验收。当前标签内容保持不变。

## 2026-12-24 · 快捷安装与说明顺序

- 用户指定对照 Mihomo Proxy（`tja414312570/magpie-mihomo-proxy`）与出口卫士（`yzd05/magpie-egress-guard`）。只读核对两者当前 README：前者提供 npm 与 GitHub 单命令安装，后者推荐 GitHub 单命令安装。采用 Magpie 已有 GitHub 来源入口，不依赖另行完成 npm 账号配置。参考 README 的 blob 分别为 `e515948ab619f92008b6ca74fc18a13fb2d2b56a`、`4a2cc38e7bd008d93382768ad014d87b8da53aff`。
- 新增根目录 `package.json`，指向现有 `plugin/index.mjs` 与嵌套页面，声明固定 YAML 依赖和产品文件白名单，不增加安装脚本。根目录与离线包保持相同包名、版本与依赖，继续 `private: true`。源码合入后可在「插件 → 添加插件」输入 GitHub 来源，或运行 `magpie plugin add github:fx-an/magpie-proxy-subscription`。
- 新安装缺省开启四个页面能力，前后端一致处理空选项；旧配置明确设置的关闭值继续保留。账号授权和内核下载仍由用户触发，没有既有配置时打开页面不启动出口。根目录清单变更纳入 CI 路径过滤，实际打包回归检查两份清单一致。
- 两份 README 的免责声明移至最后，保留原有内容与截图脱敏说明。首页改为图形安装和单命令安装，解压、校验与旧 rc.2 的四个开关放入离线安装说明。同时根据真实 Release 读回修正「尚未发布」的过期首页与检查表状态；已发布 rc.2 归档、标签和 npm 状态保持不变。
- 最终本机产品回归 **535/535**，41 文件，日志 `/private/tmp/mps-simple-install-suite.log`。根目录经过实际 Bun 打包并解压，测试依赖放在安装根目录，验证嵌套模块加载、无保存能力选项的管理页面响应、启动阶段系统凭据访问为 0、未创建业务 profile。初轮修正了旧测试对缺省停用的依赖，以及空 options 的端口访问。
- 本机官方 Magpie CLI 的隔离安装、同路径升级、移除保留恢复数据与仓库根目录免选项注册 **4/4**，日志 `/private/tmp/mps-simple-install-cli.log`，证据位于该日志给出的临时目录 `proof.json`。OS 沙箱禁止日常 HOME 与全部出站网络；宿主尝试读取 partners 列表被按预期阻止。固定上游页面解析器同时验证根目录与离线目录通过，日志 `/private/tmp/mps-simple-install-manifest.log`。
- 此批仅修改本地源码，未提交、推送或重新发布；远程 GitHub 来源的新安装尚未执行，不能用本地打包和目录注册替代该验收。未安装到用户日常 Magpie 配置，未访问真实账号、订阅或运行内核。

## 2026-12-24 · npm 分发接入与首次发包准备

- 用户要求完成项目接入及首次发布，并完成本机 npm 官方源登录。保留已有快捷安装改造，版本统一推进至 `0.1.0-rc.3`，已发布 rc.2 标签及归档不变。
- 根目录清单用于 npm 与 GitHub 安装，改为 public，增加固定官方 registry、包元数据和许可证白名单。新增根目录锁文件，YAML 与离线包使用相同固定版本和完整性值。离线 plugin 清单继续 private，已有离线构建器与安全断言保留。
- 新增 `scripts/npm-release.mjs` 和 13 项专项，覆盖临时目录统一权限后的真实 npm 打包、同源重建、上传后下载核对、版本与锁一致、内容篡改、固定仓库及标签事件、同版本冲突、丢失响应读回和分发渠道降级拒绝。
- release.yml 增加 npm-package 与 npm-publish。前者固定 Node.js 24.15.0 / npm 11.12.1，安装实际 tarball 验证页面并按不可变 ID 复核产物。后者等待六平台与两类构建成功，采用 OIDC，rc 用 next、稳定版用 latest，发布前后核对远程标签并下载 registry 字节比对。手动演练跳过两个公开发布 job，GitHub 和 npm 失败渠道可独立重跑。
- 本机完整产品 **548/548**，42 文件。最终 npm、打包和发布专项 **36/36**，actionlint 1.7.12 和固定官方清单解析通过。真实 npm tarball 安装后能解析根目录 YAML、打开页面，系统凭据调用为 0，未创建业务 profile，官方 Magpie 能注册关闭移除该目录。
- 临时测试隔离日常 HOME 和账号配置。回环检测改用 Node HTTP，避免 Bun 环境代理影响；宿主外部请求使用不可达代理阻止。未连接真实订阅、运行真实代理或发模型请求。
- 原始证据位于 `runtime/npm-release-validation/`。六平台与无发布演练、首次实际 npm 上传及 registry 来源安装将在提交后继续，完成后补充 `docs/npm-release-validation.md`。

### npm 接入远程验证结果

- 实现提交 `f3d4eea2a73011c845b5f4444f873b413ec31804` 已推送。主 CI `51526505622` 与无发布演练 `51526506558` 均在第二次执行全部 success，六个平台、两类包构建与 npm 实际安装 smoke 通过，两个公开发布 job 在演练中均 skipped。
- 首轮仅 macOS ARM64 因官方运行器容量取消，没有执行步骤。确认 annotations 后仅重跑 ARM64，保留其余成功结果。
- 下载不可变 npm artifact `17743728214`，在 macOS 同源重建与 Linux 产物逐字节一致。npm 包 63 个文件、151447 字节，SHA-256 `d02686060e2859e1e61282f7f2e86a06bc3a1d0e735d02509d8c9d245ef96270`。npm publish dry-run 验证大小和完整性不变，依赖审计漏洞数 0。
- 首次实际 npm 上传指定 next，registry 返回 E403，未满足认证条件。后续只读查询版本仍为 404，当前没有公开 npm 包。保留现场等待认证完成，未重复上传或创建长期访问令牌。

### npm 首次发布完成与认证窗口处置

- 用户完成 npm 双因素设置并明确继续发布，浏览器认证后已公开 `magpie-proxy-subscription@0.1.0-rc.3`。使用上述 Actions tarball，官方 registry 版本与下载字节核对通过，大小、SHA-256 及完整性与已验证产物相同。未再次构建并覆盖同一版本，未创建长期访问令牌。
- 官方 Magpie 在隔离配置中从 `npm:magpie-proxy-subscription@0.1.0-rc.3` 实际安装，核对根清单、版本和嵌套页面后停用、移除成功。未访问日常账号或业务 profile，未发模型请求或修改系统代理。
- 首次建包后只读复核 next 与 latest 均指向 rc.3。清理额外 latest 触发新的 npm 认证，系统登录窗口报告失败且无法取消。已中止命令，先尝试取消、Esc 与关闭页面，随后仅通过活动监视器结束本次 Edge 登录辅助进程，成功关闭弹窗和认证标签页，其他浏览器标签页保留。latest 仍存在，后续安装继续显式使用 next 或固定版本。
- 上传成功回执后曾短暂出现公开版本 404，补充最多 13 次读取、间隔 10 秒的可见性等待。只对版本缺失重读，其他错误及元数据或字节冲突立即失败，上传仍最多一次。补充传播延迟、等待上限及立即失败测试，并将 npm 专项加入六平台 CI。修改不进入产品归档，不改变已公开包的内容。
- 首个补充传播测试后本机完整回归 549/549、42 文件通过。新增等待上限及立即失败断言后完整回归 **550/550**、42 文件通过，npm 专项共 15 项。actionlint 1.7.12、Git 差异检查及使用原发布提交的公开包重建核对通过。新增 CI 步骤的远程执行结果单独记录。
- 账号侧 Trusted Publisher 尚未设置，真实 OIDC 自动上传仍须在配置后用下一新版本验证。未创建 rc.3 GitHub 标签，已公开 rc.2 标签及归档不变。
- 等待补充 CI 时，另以全新隔离配置验证公开 `github:fx-an/magpie-proxy-subscription` 安装，根清单、版本、嵌套页面文件、停用和移除全部通过，关闭之前检查表中的远程 GitHub 来源待办。该验证独立于 npm 来源测试，日志为 `runtime/npm-release-validation/github-install.log`，没有访问日常账号或业务 profile。
- 修复提交 `0f82ced721e8a215cc6ecfc3cb783298fcf8f650` 已推送，六平台 CI `51534965373` 首次执行整体 success。六个平台均执行并通过新增 npm 专项及原有验证，未重跑或跳过失败项。Windows ARM64 最后完成，耗时 18 分 54 秒。收尾文档不改变已公开产品归档。

## 2026-12-29 · 0.1.0 稳定版

- 发布提交 `10631f1738eeb9fbc85de15c5e0fd395ca14918d` 和标签 `v0.1.0` 已推送。本机 550/550，隔离 npm 归档安装、页面与 Magpie 注册生命周期通过。工作流 `52432802619` 的六平台与两类构建均成功。
- GitHub Release 已公开并设为 Latest。公开离线包为 315835 字节，SHA-256 `bb4ff8d8ef3dffa2885f6e80b93c1e91f02034eca1deffb3e74955ed8a85f958`，下载后与 Actions 产物逐字节一致。
- npm 产物 `18106463979` 与本机重建逐字节一致，SHA-256 `2af67d8063e1e97fadcdd46fa7ca4cb2c27eb6e9ac5935454b2178f8c14d2880`。自动发布的 OIDC 上传收到 `E404`，随后由维护者通过网页和发包二次验证授权上传同一产物。
- npm registry 已读回 `0.1.0`。`latest` 指向 `0.1.0`，`next` 指向 `0.1.0-rc.3`，公开归档与 Actions 产物逐字节一致，完整性值相同。OIDC 自动上传仍待用新版本验证。
