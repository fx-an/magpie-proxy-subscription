# P0-E：宿主租约、真实桌面认证与隔离模式边界

状态：**隔离可行性验证，不是产品实现或发布批准。** 2026-12-15。

## 1. 目录锁与实际宿主的组合出现了明确缺口

[实际宿主 × 保守租约探针](../spikes/p0/host-lease/README.md) 不再只运行分离组件：它让固定 stock 源码真实加载 Bun 模块，经受控 HTTP 明确启动假内核，再通过实际 SetOptions/EndHosts 结束宿主。

- 正向成立：模块加载、status、未授权/未确认调用不获取租约或启动 core；六次并发明确 start 只有一次启动。用户先明确 stop 并等自有 child 退出后，租约可释放，宿主 replacement 后可再明确启动。
- 负向成立：core 仍运行时发生 options replacement 或 EndHosts，宿主与自己的 core 都实际退出，**目录租约原记录却仍在**。新宿主不会猜 PID 或删旧锁，所以新的明确 start 安全拒绝，不能恢复可用性。
- 原因不是“stock 一律直接强杀宿主”。实际先关闭 stdin，stock JS 等 Magpie RPC 完成后 process.exit；没有可 await 的插件退出清理 hook。宿主退出后 Go 对自己 session 中剩余 child 做硬清理。本轮两个负向分支的宿主都先正常 exit，core 随后被清理。

旧测试仍保留这些反例。PASS 表示准确复现了拒绝恢复，不是产品恢复通过；不能在正式实现中用删除未知锁、按名称扫进程或接管任意 PID 来让结果变绿。

## 2. 更窄的内核锁生命周期候选

[独立 Darwin/Bun 探针](../spikes/p0/kernel-lease/README.md) 验证了：把锁对应的打开文件描述符交给假 core，而父进程只关闭自己的副本，锁可以由 core 的实际生存期持有。

父进程被结束时，core 仍活着就仍排斥新持有者；core 自行退出后，OS 释放锁，同一个持久 inode 可再获取。没有 unlink、PID 接管、额外常驻服务或新的系统依赖。这与崩溃后永久残留的目录锁不同。

独立 stock-host 组合候选也通过最小两分支：IPC 保留在 fd3，Bun 假 core 实际 fstat 核对 fd4 的 dev/ino 后才 ready，父进程只 close。运行中的 options replacement 清理旧 core 后，新宿主仍默认 stopped；明确 start 可拿同一 inode，再明确 stop 后 Go 竞争者可获取锁。EndHosts 后同 inode 也可获取，Warm 仍按 stock 规则拒绝，没有测试性重置 ended。

这仍只是候选机制：**假 core 特意保留 fd4，不是 Mihomo 的行为证明。** 其他平台、代理端口、自动启动、持久数据并发均不能从这条机制探针推定。旧目录锁的两个顶层/三个叶子及原有反例完整保留。

执行核对：目录锁组合最终两轮 1.673s / 1.579s；内核 FD 组合最终两轮 1.500s / 1.527s，每组均 exit 0。根独立复跑分别 1.611s / 1.549s（合计 3 顶层 / 5 叶子）；根独立锁机制探针最终连续三次通过。EndHosts suite 分别在新 Go 进程运行，不用 count 重置全局结束状态。

代码复核发现新 HTTP fixture 只转发认证头而丢弃 Origin；已在两个独立 fixture 修正为保留 Origin/预检头，原 control 服务未改。新增有效测试 token + 恶意 Origin 的 start=403/bad_origin、零锁零 core 断言，通过后才取上述最终数字。这是源代码审查修正，不伪装成曾测过原生来源。

## 3. 原生桌面：从构建前失败到真实单页通道证据

[native 审计与离线门禁](../spikes/p0/native-bootstrap/README.md) 确认现有 web 引导不能直接拿来声称桌面可用：native SDK 的 service 为空，实际路径需经真实 parent/SDK 取得固定回环 UI 配置后导航；原始静态页的 CSP 不允许直接 fetch，HTTP UI 还需实测 WKWebView 的 Origin/CSP 行为。

本机有 CLT/clang 和缓存 Go，但缺少固定源码要求的 **Wails v3.0.0-beta.24** 源码/zip。GOPROXY=off 下编译设置即失败，没有运行 stock 测试正文、窗口、parent、Bun 或认证请求。两次代理执行与根复核均确认这一点；根复核原命令 exit 1、0.30s。不是“WKWebView 不支持”的证据，也不是“native 已通过”。

没有下载构建依赖、安装 Xcode、启动用户现有 Magpie 或使用浏览器/伪 SDK 替代 native。若继续，需要单独允许将固定上游依赖补齐到项目构建缓存；保持原版版本与 go.sum 校验，不改锁文件，不安装系统应用。

**后续决策已收到**：项目所有者明确选择“允许补齐构建缓存，继续隔离验证”。这解除的是固定 Go 构建依赖下载门禁，不改变上述离线实验历史；原生兼容性仍须等真实测试结果。无代理内核下载、版本升级、用户 Magpie 安装或真实账号操作授权。

**获批后的能力门禁更新**：同一固定 Go 模块源直连超时，未编译；核对系统已有 HTTP(S) 代理配置后，仅对该构建命令使用其现有路径重试。固定依赖及正常校验通过，stock 最小 WKWebView 静态脚本/样式测试真实 PASS（测试 3.35s、包 4.880s；下载编译总 wall 145.22s），go.mod/go.sum 摘要未变。此结果只解除 native 测试运行能力门禁；完整插件 parent/SDK/Bun 认证通道仍待独立探针，不沿用前述构建前状态冒充新通道通过。

**随后全链实测**：[独立 overlay](../spikes/p0/native-bootstrap/p0_native_bootstrap_test.go) 创建禁止激活的隐藏真实 Wails/WKWebView，只调用 actual Handler/ownWindow，不调用启动产品后端的 gui.Run。完整 stock parent 资产、pagebridge、SDK、options 和 Bun 都实际执行；追加的 [driver](../spikes/p0/native-bootstrap/driver.js) 只点真实页面入口、收消息并明确触发 iframe 内真实启停按钮，不回复 SDK 或替换 fetch。

- 无预置 token：单页真实 SDK 两次 get、一次 set，经历共享宿主重启；Bun audit 为 noToken→hasToken，打开和 framing HTML GET 均 starts=0。
- wails: 父页面、同一 iframe source、消息及实际 HTTP Origin 均为 null。无/错 key 的实际 WK 请求分别 401，正确 status 200/stopped；证据由 UI 及后端路由 audit 双重核对，不拿 Node fetch 替代。严格 Host、exact loopback connect-src、opaque sandbox 和 wails://localhost ancestor 未放宽。
- fragment 在 WK 中真实移除。审查发现早期前端把固定 synthetic admin canary 从字符串片段拼回，**不符合后台-only**；保留早期 PASS 为 superseded，删除全部客户端 canary 知识，改后台随机生成并扫描四份资产/options，仅输出布尔审计。最终两个重复及根独立复跑均用纠正版，不以旧 DOM substring 检查当秘密隔离证据。
- 初始 status 后，程序化 DOM 命令点真实按钮才 starts=1，再明确 stop；不是可信人工手势能力或自动动作重放。每轮最终 hostRunning=false/uiClosed=true，子进程退出后才停止完成。
- 纠正版两轮测试 3.35s/2.12s，包 7.205s、总 wall 34.77s，exit 0。根独立再跑测试 3.16s、包 4.630s，exit 0。模块摘要不变。可公开的 [结构化结果](../spikes/p0/native-bootstrap/evidence/native-summary.json) 和 [完整脱敏记录](../spikes/p0/native-bootstrap/evidence/native-canary-final.txt) 保留警告、实际来源与清理结果。

这只验证固定 stock 源码的 macOS 单页通道；没有已安装版本、真实账号/API 操作、真实内核、首次并发收敛、native 重连或产品安全保证。Go 后台 catalog 网络尝试被 offline guard 拒绝；Bun fixture 业务只访问固定回环。

2026-12-17 对此 native 探针再次运行，用户显式触发的页面内重连通过真实 parent/SDK 返回原始 bootstrap，随后重新读取当前 options 并恢复状态查询。观察到主窗口未重载，options 读取由 2 次增至 3 次，写入仍为 1 次，未重复启停操作；host 与 UI 服务正常关闭。该结果补充了探针级重连证据，但 fixture 仍使用旧的页面级 options token 初始化方式，不能作为 schema v6 产品后台身份或产品页面已集成的证明。

产品侧当时新增稳定 profile 映射与跨宿主首次创建门闩，尚未连接 native 页面和控制服务。固定 SDK 在 native 中不给页面 `magpie.service`。2026-12-19 已转向[用户主动配对](page-pairing.md)，无需自动交付 profile token；桌面 loopback UI 导航与配对仍待真实 native 验证。不能将上述 fixture 重连计为产品通过。

根另按已验证 SHA-256 的官方固定归档逐项对比缓存源码，**14,240 个归档普通文件均字节一致**，包括 module 文件；没有为通过探针修改 stock。

## 4. 产品门禁仍在

- 有效设置保留与旧记录正规化的用户决策不扩大为全状态安全、CAS、普通 Claude 客户端同步或真实环境写入批准。
- kernel-lock 候选即使通过假 core 组合，也仍需真实 core 的独立批准与验收，不能复制成产品恢复保证。
- 原生单页通道已有真实证据，但发布版本兼容、并发初始化及恢复未放行；不把 web 通过替代 native，不把固定源码测试扩成已安装版本声明。
- [验收矩阵](acceptance-matrix.md) 明确区分接口可行性与尚未实现的订阅、快照、稳定入口、持久化、升级/卸载及许可工作。先确认可执行的设计/范围与实施计划，再实施产品。

## 5. 真实内核的单独授权（先前未批准，现已获批隔离探针）

托管内核方向尚缺真实可执行文件生命周期证据。为使下一次授权具体可核对，仅查询了 [Mihomo 官方发布元数据](https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.35) 和 [单个资产元数据](https://api.github.com/repos/MetaCubeX/mihomo/releases/assets/869492457)，没有下载或运行内核。

候选固定为 v1.19.35 的 macOS ARM64 官方 gzip，大小 20,665,854 字节，发布资产声明 SHA-256 `82964a173f0c8741e22cf361dd9b78da1e8840c02ec0a1af6b5aa849a684aed7`。元数据摘要是未来下载校验依据，不代表已下载实物校验或独立签名认证；release 也不是 immutable 声明。全量 latest API 响应因长度截断的解析失败已改为查询完整单资产数据，没有拿残缺 JSON 当证据。

若获得单独授权，最小实验才可下载、校验与限量解压，在独立临时目录只运行本地合成配置，验证真实进程是否保留继承锁及 stock 宿主清理后能否安全重新启动。不得自动抓取地理数据库、规则、订阅或探测公网，也不安装到用户 Magpie、不接真账号、不注册常驻服务。未获此许可前，只继续现有假 core 与 native/API 隔离工作；不把构建依赖许可扩大为内核执行许可。

**后续明确决策**：所有者选择“允许固定官方内核的隔离验证”，批准上述特定资产的校验下载及本地合成配置限时执行。该有限实验将独立记录为 P0-F；此许可不把此前假 core 结果改写为真实证明，不授权产品安装器、代理转发、真实订阅/账号、系统代理/TUN 或常驻服务。

后续已完成 [P0-F 独立真实探针与根复跑](p0-f-findings.md)，填补该固定二进制/Darwin 继承 FD 和 stock 清理缺口。以上“只查元数据/未下载”保留 E 当时状态，不是当前全项目状态。

## 6. 已有 Claude 隔离模式：可核对的窄状态，而不是防并发同步保证

[新增 E 探针](../spikes/p0/admin-api/p0_proxy_isolated_test.go) 仅在 D 的真实公开 DTO 严格条件上增加 present isolated=true，不在保存请求中切模式。实际 GET 中隔离账号没有 CLI Active/Held，不能伪造 Active=true；正常独立 Magpie 登录的完整 User 才是目标键。

完整合成 A+B 隔离状态中，原 CLI-held A 正确显示 lapsed，D/E 整个供应商拒写且零保存。另一个合成状态只含已具独立目录的 B，CLI A 的合成身份文件仍保留，真实 GET 显示唯一 non-lapsed B/Active=false。此 fixture 不是删除用户登录记录或建议切模式来过门禁；rich 状态明确 SwitchOnly=false（该值与隔离相容），不推广到所有隔离历史。

三个真实 handler 正向覆盖有效 owned settings/record、两文件缺失及无效 JSON。客户端文件与三份身份位置检查存在性、字节、权限和实际 mtime；保持隔离时只有目标 Provider map 变化，不新建缺失文件。根进一步把“缺失文件”一叶组合真实首次空 map：lower setup 后正式 GET 确实省略 accountProxies，然后仅由 GET 构造首次绑定，不要求用户先手动设置代理。四个 false/missing/null/string 的 isolated DTO 拒绝控制明确是纯单元变体。

确定性负例仍成立：review/fresh GET 为 true 后，外部 lower Save 改 false；测试刷新发现后真实 GET 再见 CLI A，重置并核对合成 env baseline 以区分两次写的归因。随后正式 handler 对目标 B 保存，却真实同步**当前 CLI A** 的代理到 settings/record。结果 unknown、一次保存、不重试/回滚。身份文件未变不等于环境未变，前检 true 不是 CAS。

最初 Go shim+禁用 sumdb 的命令在测试前失败；选缓存绝对工具后，第一次真实 E 的七叶通过、race 因旧发现缓存而失败 4.539s。一次明确刷新缓存且仍要求真实 GET 的修正后 E 3 顶层/8 叶子通过 3.777s。第一次完整三轮（根补首次绑定之前）27 顶层/137 叶子每轮通过，包 102.275s；根该版本独立全套通过 31.737s。根补首次绑定后的最终 A–E **27 顶层/137 叶子每轮、count=3 全通过，89.394s、exit 0**；保留全部旧测试与负向模式竞态。最终数字没有沿用补充前版本。

本轮另独立复跑原 control/lease：Node 23/23（385.589ms）、Bun 23/23（265ms）；选定上游 14 顶层通过（plugin 3.360s/gateway 3.463s/gui 4.746s）。这些与 API/native 计数分别报告，不混成全产品通过率。

最终集成复核没有改 A/B/C/D 原测试或共享 control/lease。根在全部 native/API 测试后再次验证官方归档 SHA-256 与 14,240 个 stock 普通文件完全一致；校验脚本初稿误用了本机 Python 3.10 不具备的 hashlib.file_digest，改为等价流式 SHA-256 后通过，该诊断不是源码变化或测试失败。下载入口另加显式 opt-in，缺失时 exit 2、未联网。公共证据保留测试路由 Host/Origin，但移除系统代理/bypass 值与个人绝对路径。
