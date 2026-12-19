# P0 隔离验证

**已完成 P0-A 至 H 的分项隔离验证，生产写入仍待验证。** 项目所有者在 2026-12-14 明确批准使用正式 Management API 的修订设计，并开始 P0 隔离验证。

历史 [P0-B 记录](p0-b-findings.md) 证明公开 DTO 的模型选择来源有实际不可逆反例，并验证跨进程组件与 web 引导。后续证据见 [P0-E](p0-e-findings.md)、[P0-F](p0-f-findings.md) 与 [P0-G 账号矩阵](all-account-types-audit.md)。已发现的限制仍然适用。

后续已选择保持原版、论证受限首版。[P0-C 记录](p0-c-findings.md) 验证了标准原生夹具的字段保留，也证明公开条件不能认证全部隐藏历史状态；Claude 有客户端环境同步与动态 egress 边界。真实双页面探针复现同一插件的旧 options 快照竞争，不是不同插件之间的 options 覆盖。

2026-12-15 已确认允许原版整理旧内部记录、继续验证有效设置保留。[P0-D](p0-d-findings.md) 补上首次空 map 绑定、孤立代理保留、配置/健康分离与 web 显式重连证据。原生桌面与宿主所有权组合验证仍在门禁内。

[P0-E](p0-e-findings.md) 已用真实宿主组合证明目录锁恢复缺口，并探索继承式内核锁假 core 候选。原生初测缺依赖未编译，后获准补齐固定缓存，真实 WKWebView/parent/SDK/Bun 单页引导及明确假 core 启停通过；另补已有隔离模式下的客户端文件保护与模式 TOCTOU 反例。2026-12-17 native fixture 显式重连探针通过，但不等于产品重连。产品功能与可行性证据分列于 [验收矩阵](acceptance-matrix.md)。

**2026-12-17 页面竞争处置。** profile 初始化与控制身份后台选举已有测试证据，调查和架构决策收敛。固定 Magpie bridge 没有可认证当前插件 iframe 的秘密引导能力，因此产品管理页面暂不接入，P0 产品验收保持未通过。产品页面不得写 Magpie options，用户设置和运行态使用 profile 数据库。限制范围、证据和重开条件见 [P0-C 记录](p0-c-findings.md#8-2026-12-17-页面竞争的处置结论)。

**2026-12-19 页面路线修正。** 改用[本机命令签发一次性码、用户主动配对](page-pairing.md)，不再依赖上游新增秘密 API。官方 Magpie v0.1.6730 Web 已实测页面导航、鉴权状态读取、双页面独立会话及宿主重启后重新配对。此实验不打开 profile 或账号，后续还需完成业务接线与 native 验收。

本阶段只产生可丢弃探针与证据，不构成可用插件、最低版本声明或正式发布。未经新的集成结果，不把 Node 组件测试说成已通过 Magpie/Bun/浏览器的完整验证。

## 安全边界

- 不创建真实 Magpie 管理密钥，不修改主配置或账号代理，不读取真实账号凭据。
- 真实处理器验证只能使用临时 HOME 与合成供应商/账号/key。
- A–E 内核为假的测试子进程；F 单独获批校验并限时执行特定官方 Mihomo，仅本地合成配置，全部代理端口关闭。不连接真实订阅，不把 F 权限扩成产品运行/安装批准。
- 用 Go overlay 注入临时测试文件，保持上游 Magpie 源码不变。
- 下载、工具链和构建缓存放在忽略的工作区目录；测试使用独立临时 HOME/已核对所有权的临时目录。不提交机器路径、日志中的秘密或工具二进制。

## 探针与门禁

| 项目 | 要证明什么 | 不能据此声称什么 | 当前状态 |
| --- | --- | --- | --- |
| 管理 API | 合成账号识别、绑定、改绑、解绑、原代理恢复、切换、设置保留和并发限制 | 通用安全写适配器、跨客户端 CAS 或真实账号已配置 | A–E 加 G 每轮 31 顶层 / 160 叶子，三轮通过，无跳过，共 141.590 秒。含普通 Claude 切回被拒且仍选中 B 的反例。见[测试记录](../spikes/p0/admin-api/README.md#p0-g-binding-and-switching) |
| 插件并发与中断核对 | 互斥、拒绝过期预览、未决记录阻止重发、确认时重新读取 | 不约束其他客户端，未验证真实宿主目录映射、断电或所有账号类型 | [P0-H](../spikes/p0/write-lock/README.md) 专项每轮 10 例。A–E、G、H 合计每轮 33 顶层 / 170 叶子，三轮通过，共 160.489 秒，外部覆盖反例每轮均复现 |
| 控制通道 | token、Host/来源限制、窄路由、后台 key 隔离 | 全平台完整插件安全验收 | Node/Bun 各 14/14；纯 sandbox 8 项通过，另有真实页面引导 |
| 多实例与假内核 | single-flight、合作进程租约、自有 child 关闭 | 全量 CLI/平台排他性、真实 core 继承 FD 或崩溃自动恢复 | 独立 lease Node/Bun 各 9/9；E 的实际宿主组合 3 顶层 / 5 叶子：保留目录锁残留反例，另验 Darwin 继承式 FD 假 core 候选 |
| 实际宿主与页面 | Bun 进程树、CLI 端口、真实 options/bridge/service | 用户旧版本、并发首次初始化已解决或自动恢复 | 上游 14 顶层通过；web 引导/重开及旧页显式重连、native WKWebView 单页引导通过；双页面 token 竞争仍存在 |
| options 竞争范围 | `SetPageOptions` 锁内重读后替换目标插件整个 options 对象；其他插件条目会保留 | 不同页面仍可用同插件旧快照互相覆盖兄弟字段；每窗口一个 iframe 不能限制其他窗口 |
| 固定真实 core | 官方特定 Mihomo/Darwin FD保持、无父副本、stock结束及明确重启 | 其他平台/构建、内部重启、长期恢复、真实代理出口或产品installer | F 1顶层/2叶子，根一般设置readback加强版1.659s、最终guard/privateTMP版1.527s；各479选定hash不变 |

## 环境基线

- 本机：macOS ARM64；Node v24.15.0。系统原有 Go 为 1.25.1，未发现 PATH 中有 Bun。
- 已在忽略的工作区缓存准备 Go 1.26.8 与 Bun 1.4.2，未升级系统 Go、安装的 Magpie 或用户插件环境。
- Bun GitHub release 直接下载超时；改取官方 npm registry 的 `@oven/bun-darwin-aarch64@1.4.2`，不执行安装脚本，校验 registry 提供的完整 SHA-512 integrity 后只提取预期可执行文件，并验证版本。开发工具取得成功不代表已实现 Mihomo 安装器。
- 最初本地 Magpie 归档被发现截断、缺失 `third_party`，导致第一轮构建失败；这不是上游构建缺陷。重新取得完整固定提交归档，验证 gzip 完整性、路径与成员类型后安全提取；4 个上游 fork 模块均保留，未偷换成普通依赖版本。
- 使用 [固定提交官方归档](https://codeload.github.com/yetone/magpie/tar.gz/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf)，本次归档 SHA-256：`26d762f18e75280640f3a8943781d26a889d15b58266030ca0be2794d39108a3`。原不完整只读调研目录不动，完整夹具位于工作区缓存。

## 实测：管理 API 的保存边界

探针见 [测试](../spikes/p0/admin-api/p0_proxy_binding_test.go) 与 [运行说明](../spikes/p0/admin-api/README.md)。通过 Go overlay 调用实际 GUI 管理处理器；独立 gateway 测试验证真实授权 guard，探针自身并不替代整条 HTTP 集成链。

1. 正式 `GET providers` 可列出 Codex/Claude 各两个合成登录账号及三个合成 KeyID（含关闭的 key），未回显测试中的完整秘密 canary。
2. 自定义 API-key 供应商的最小 `{id, accountProxies}` 请求返回 400，原因是缺少 base URL；原存储未改变。
3. **Codex/Claude 的同样最小请求返回 200，但清空原模型、fallback、unlisted 设置，并替换整个账号代理映射，导致兄弟账号代理丢失。** 这是危险行为复现，不是推荐写法。
4. 对三类夹具，显式保留编辑字段并合并整张代理 map，可做到持久字段比较中仅目标代理变化，且正式 `GET providers` 能读回完整预期代理 map。**这里的编辑表单由测试存储真值构造，不证明仅凭公开 GET DTO 就能无损重建生产请求。**
5. 编辑表单省略 map 时保留；显式 `{}` 清空。
6. 两个客户端读取同一旧状态，分别修改不同账号，再先后保存：两次均 200，第二次把第一次的变更还原。该反例不需要并行线程即可证明接口不提供所需 CAS 保证。插件内锁、重读和读回不能消除外部客户端的竞态，也不应自动“回滚”外部修改。

最终集成复跑：6 个顶层 / 11 个叶子用例通过，约 3.427 秒；此前 `-count=3` 重复运行亦通过。负向边界用例的 PASS 仅表示成功复现限制。

## 实测：控制通道与浏览器

- [组件探针](../spikes/p0/runtime/README.md)：Node v24.15.0 与 Bun 1.4.2 各 14/14 通过，覆盖秘密隔离、固定业务路由、Host、bearer、来源、体积限制、显式启动及关闭。
- 随机控制 token 与后台管理 key 分离；仅后台构造固定上游请求，页面不能带任意路径/请求体借用管理权限。
- opaque-origin 浏览器请求带自定义鉴权头时需要 CORS 预检；默认 strict 服务拒绝，不能因为 Node fetch 成功就声称浏览器能用。显式 opaque 模式只允许无副作用的固定预检，实际业务另验 token；`null` 不是身份。
- [浏览器夹具](../spikes/p0/browser-opaque.mjs) 在真实 Chromium 158 运行：8 项检查均为 true，包括父页面观察到消息来源为 `null`、默认停止、strict 被浏览器拒绝、错误 token 被拒绝、脱敏账号 DTO、假内核启动/停止以及普通来源被拒。
- 夹具第一轮因经典脚本误用顶层 await 失败，观察后改为 module 并复跑通过。最终浏览器任务空间已关闭，测试服务器已停止。
- **浏览器夹具不是 Magpie。** token 引导是人工合成输入，未验证真实 options 首次竞争、Magpie iframe 完整 CSP、服务导航、native WebKit 或远端 web 模式。当前结论仅是通道方案在真实 sandbox 浏览器中的组件可行性。

## 实测：宿主与生命周期

[选定上游测试脚本](../spikes/p0/run-upstream-checks.sh) 在固定源码与真实 Bun 1.4.2 下运行：plugin 4、gateway 2、gui 8 个顶层测试全部通过。

- Bun 宿主正常 stop、超时强杀及自行退出，均清理测试插件的后代进程树。
- 普通 CLI 服务端口被挪到自己的空闲端口，不等待 app 已占用的原端口；其他 options 保留。
- 页面读取权限、options 设置/读取与限制、页面隔离、宿主 warm 门禁、web guard、服务反代已通过**上游测试**，不是完整本插件的端到端验收。
- 管理 guard 验证无 key/错误权限/远程 local-key/浏览器头/DNS rebinding 被拒，授权后端调用通过；admin 与 Library 权限分开。
- P0-A 组件的 8 个并发 start 只生成一个假 child，关闭等待自有进程退出；P0-B 增加了独立保守租约。P0-E 已组合真实宿主与窄控制入口：目录锁在 running replacement/EndHosts 后残留；Darwin 继承式 FD 候选可在自有假 core 退出后重获同 inode，无删锁接管。不是完整 CLI、真实内核或期望状态自动恢复证明。

## 复现入口

先按上述固定提交与工具版本准备完整源码夹具、工作区 Go 缓存和 Bun；运行器不会安装插件或启动用户产品。默认夹具位置为忽略的 `.cache/upstream-d4ac6cbf`，可用 `P0_MAGPIE_SOURCE` 指向另一个完整只读夹具。

```sh
bash spikes/p0/admin-api/run.sh
bash spikes/p0/run-upstream-checks.sh
node --test spikes/p0/runtime/control.test.mjs
.tools/bun-1.4.2/bun test spikes/p0/runtime/control.test.mjs
node spikes/p0/browser-opaque.mjs
# 在浏览器打开打印的本地 URL，检查结果；随后停止服务（也会在三分钟后自动关闭）。
```

Go 测试 HOME、代理环境与 keychain/agent 工具由上游 testenv 隔离，公网请求由 Offline 拒绝；合成登录 fixture 再次使用临时 HOME。构建与模块下载发生在准备阶段，不等于测试访问真实供应商。

## 结果与后续

**P0 结论仍限制真实账号写入。2026-12-15 已获准开始 [P1 本地开发](../PROGRESS.md)。** 已验证正式 API 的存在与部分能力，但最小补丁与跨客户端无损写入假设已被反例推翻，不能将“测试全绿”写成“安全关联已完成”。

P0-B/C/D/E 已补充公开 DTO 重建、受限条件、跨进程组件、宿主组合与真实 web 引导/竞争/显式重连证据。余下项目见 [当前未通过门禁](p0-e-findings.md#4-产品门禁仍在)，不把下列工作理解成可以绕过门禁继续写产品：

1. 依据已有公开 GET 探针确定版本限定的准入/拒绝规则；不从标准 fixture 外推复杂供应商或全部历史账号状态，不要求用户清空模型适配插件。
2. [P0-H](../spikes/p0/write-lock/README.md) 已验证插件写锁和同一操作的二次核对。正式接入需统一宿主与页面的配置身份，补齐差异预览、外部修改提示和无法确认时的处理流程。
3. 页面不写 options，业务设置继续使用 profile 数据库。用户主动配对已在原版官方 Web 宿主完成连接实验，继续接 profile、native 和业务恢复，不再等待上游新增 API。旧 web 固定 canary 与 native fixture 保留各自证据范围，不能提升为完整产品通过。
4. F 已按单独许可验证固定官方 core/Darwin 的继承 FD 与 stock 清理；其余构建/平台、内部重启及 CLI/主进程/端口/数据并发仍待正式范围与验收。真假内核和已测/未测路径分开报告。
5. 按 [v0.1.0 计划](v0.1.0-plan.md)逐项验收。任何时候都不暗中改文件或退回手动关联。
