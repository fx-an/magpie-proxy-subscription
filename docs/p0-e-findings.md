# P0-E：宿主退出、租约生命周期与原生桌面前置门禁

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

## 3. 原生桌面尚未进入测试正文

[native 审计与离线门禁](../spikes/p0/native-bootstrap/README.md) 确认现有 web 引导不能直接拿来声称桌面可用：native SDK 的 service 为空，实际路径需经真实 parent/SDK 取得固定回环 UI 配置后导航；原始静态页的 CSP 不允许直接 fetch，HTTP UI 还需实测 WKWebView 的 Origin/CSP 行为。

本机有 CLT/clang 和缓存 Go，但缺少固定源码要求的 **Wails v3.0.0-beta.24** 源码/zip。GOPROXY=off 下编译设置即失败，没有运行 stock 测试正文、窗口、parent、Bun 或认证请求。两次代理执行与根复核均确认这一点；根复核原命令 exit 1、0.30s。不是“WKWebView 不支持”的证据，也不是“native 已通过”。

没有下载构建依赖、安装 Xcode、启动用户现有 Magpie 或使用浏览器/伪 SDK 替代 native。若继续，需要单独允许将固定上游依赖补齐到项目构建缓存；保持原版版本与 go.sum 校验，不改锁文件，不安装系统应用。

**后续决策已收到**：项目所有者明确选择“允许补齐构建缓存，继续隔离验证”。这解除的是固定 Go 构建依赖下载门禁，不改变上述离线实验历史；原生兼容性仍须等真实测试结果。无代理内核下载、版本升级、用户 Magpie 安装或真实账号操作授权。

根另按已验证 SHA-256 的官方固定归档逐项对比缓存源码，**14,240 个归档普通文件均字节一致**，包括 module 文件；没有为通过探针修改 stock。

## 4. 产品门禁仍在

- 有效设置保留与旧记录正规化的用户决策不扩大为全状态安全、CAS、普通 Claude 客户端同步或真实环境写入批准。
- kernel-lock 候选即使通过假 core 组合，也仍需真实 core 的独立批准与验收，不能复制成产品恢复保证。
- 原生桌面兼容性暂为未测；不把 web 通过当作 native 通过，不擅自把需求改为仅 web 首版。
- [验收矩阵](acceptance-matrix.md) 明确区分接口可行性与尚未实现的订阅、快照、稳定入口、持久化、升级/卸载及许可工作。先确认可执行的设计/范围与实施计划，再实施产品。
