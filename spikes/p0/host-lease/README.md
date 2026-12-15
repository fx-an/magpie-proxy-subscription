# P0-E host × conservative lease — throwaway, fake-only

**原 mkdir 结论不变：显式 stop 路径可组合；running core 的 stock 宿主 replacement/EndHosts 会留下锁。另有独立 Darwin kernel-fd 候选，仅 Bun fake core 组合验证通过；不是产品恢复实现或真实内核 FD 保持承诺。**

2026-12-15，macOS arm64，Bun 1.4.2 / Go 1.26.8。固定源码目录由项目既有官方归档夹具提供，SHA 为 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`；它不是独立 Git checkout，未用上层本项目的 Git HEAD 冒充 upstream SHA。本轮不改上游、module 文件、既有 runtime 或 page-bootstrap；不 commit。

## 先审计：stock 到底如何停宿主

已读取实际 host/tree/stopping/options 测试，并沿实际源码确认：

1. `SetOptions` 保存后 `RestartFor`，旧宿主 `retire`：没有正在回答的 **Magpie RPC** 就立即 `stop`；有则让其回答（至多 `retireWait`）。插件自己开的 HTTP 控制服务和运行中的 core 不算这些 RPC。
2. `host.stop` 先关闭 stdin，并非直接先 SIGKILL。stock JS 的 readline close 在 pending 为零时直接 `process.exit(0)`，非零则在 `done()` 后退出。没有发现可 await 的插件 shutdown/dispose 回调；不能把另一个 built-in pluginrt 的 `OnDispose` 套到这个 OpenCode Bun host 上。
3. Go 等宿主最多 2 秒，仅 auth renewing 特例可延到 15 秒，之后 `Tree.Kill`。Unix 树是独立 session；`Tree.Wait` 即使宿主正常退出，也会 SIGKILL sweep 剩余组成员。`Tree.Stop` 虽有 SIGTERM grace，但 **host.stop 不调用它**。
4. `EndHosts` 设置 `live.ended`，关闭/等待全部宿主，并且拒绝此 Go 进程后续启动宿主；不能在测试里重置该标志冒充真实重启。

本次两个负向分支实际 `old.wait() == nil`，即宿主先正常 exit；core 仍由 stock tree sweep 结束。不能把这次观察写成“宿主一律直接被 SIGKILL”，也不能把“宿主正常 exit”写成“插件拿到了异步清理时间”。

审计位置：

- [stock host lifecycle](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/host.go#L968-L1103)、[EndHosts](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/host.go#L571-L597)、[JS close](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/host.js#L4891-L4894)。
- [Tree.Wait / Kill / Stop](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/proc/tree.go#L34-L89)、[Unix SIGKILL sweep](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/proc/tree_other.go#L25-L75)。实际机制在 `internal/proc`，不存在被口头称为 `internal/treeproc` 的目录。
- [真实 tree 测试](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/host_tree_test.go)、[stopping 测试](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/host_stopping_test.go)、[实际 options/service 测试](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/plugin_pageservice_test.go)。glob 确认 `host_options_test.go` 不存在。

## 最小组合，而非复述组件测试

[fixture backend](<fixture/server.mjs>) 只组合既有 [lease](<../runtime/lease.mjs>)、[FakeRuntime](<../runtime/runtime.mjs>) 与 [HTTP control](<../runtime/control.mjs>)。明确 start 在串行队列中 acquire 后才调用 fake.start；明确 stop 先等自己 ChildProcess 真退出，再以原 nonce handle 释放。status 不 acquire、不 spawn；模块 load 仅建立 fixture loopback service。未加入异步 exit cleanup 伪承诺、supervisor、伴随服务或 recovery。

[Go overlay](<p0_host_lease_test.go>) 添加测试到固定源码的 `internal/plugin` 包，不替换任何 stock 实现。固定源码没有名为 `Client` / `PageService` 的 Go API；本轮调用真实 `Plugins`、`Warm`、`SetOptions`、`EndHosts`，加载有 page.service metadata 的本地固定模块，并通过直接 HTTP 操作 fixture，不声称 browser/native UI 验证。

每轮 **2 顶层 / 3 叶子**：

| 路径 | 实际断言 / 事件计数 |
| --- | --- |
| 正向：明确 stop 后 options replacement | stock 模块 load 与 status 无锁无 core；错误 token=401、未确认=400 仍无锁；6 个并发明确 start 只有一次 fake 启动；stop 后 core 确实退出、锁目录消失。真实 SetOptions 换 host；新 host 仍 stopped/starts=0，明确 start 可再成功，再明确 stop。总事件 loaded=2 / started=2 / stopped=2。 |
| 负向：running core 时 options replacement | 旧 host 真退出，自有 core 真退出，旧 nonce record 字节不变；新 host 明确 start=HTTP 500（公共层只给 operation_failed），仅内部 fixture status 显示 LEASE_HELD、running=false、starts=0；新 host 明确 stop 也不能删除旧锁。事件 loaded=2 / started=1 / stopped=1（最后 stop 属于新 host，无 core、无旧 lease handle）。 |
| 负向：running core 时 EndHosts | 旧 host/core 真退出，旧 nonce record 不变；同 Go 进程 Warm 拒绝“magpie is restarting”。事件 loaded=1 / started=1 / stopped=0。没有重置 ended；没有执行新的 Go/Magpie 进程来声称验证跨主进程重启恢复。 |

**负向测试通过，表示反例被稳定复现，不表示恢复门禁通过。** 本轮明确证明 stock 换 host 后，新的租约竞争者仍 fail closed；没有实现或验证可用的恢复流程。

## 隔离与所有权边界

- stock `TestMain` 的 `testenv.RunIn(... Offline())` 保留；stock `sandbox` 设置每例 synthetic HOME / USERPROFILE / XDG 目录。启用 NO_KEYCHAIN，固定自己 fixture 的绝对模块路径，不加载用户 profile、真实账号或订阅。
- Go `-mod=readonly -tags nogui`、CGO=0，缓存沿既有 GOPATH/GOCACHE/GOTMPDIR。运行器直接用已有缓存 Go 二进制、`GOTOOLCHAIN=local` / `GOPROXY=off` / `GOSUMDB=off`；没有下载、安装依赖。
- token 是 fixture 内可预测测试值，不是产品认证秘密。control 所需 adminKey 参数只是从不使用的 synthetic sentinel；仅转发 status/start/stop，accounts 路由不可达，没有管理 API 请求或真实管理 key。
- stock host 会重新检测系统 proxy，所以清空 shell proxy 变量不等于禁用 stock proxy 检测；日志仍出现本机回环 proxy。所有本轮业务请求仅去 fixture 的 127.0.0.1；Go catalog 外网企图被原 offline guard 拒绝（日志明确记录），不算外网验证。
- FakeRuntime spawn 的 env 为空、detached=false，未起 daemon、service 或真实代理内核。运行时清理只针对自己 ChildProcess handle + 原 nonce lease handle。
- PID oracle 只读取 fixture 自己 live ChildProcess 返回的 PID，借 stock `living` 观察其是否已退出；不对用户 PID 扫描/kill，不按 PID 猜测接管。stock 负责结束自己创建的宿主 session。
- 保守租约是**合作同 UID、私有目录模型**，不是恶意同 UID 文件系统竞态防护。新 host 不删锁接管；残留锁最终仅随 Go 自动移除已验证归属的临时 fixture 整体清理，不是 runtime recovery。

## 复现与执行记录

从本项目根目录执行（只用已有缓存）：

```sh
bash spikes/p0/host-lease/run.sh
```

`EndHosts` 分支必须最后运行；运行器固定 `-count=1`。重复须重新执行脚本，创建新的 Go 进程，不能 `-count=2` 后测试性复位全局 ended。

| 记录 | 结果 |
| --- | --- |
| 初次 shell 前置失败 | 日志目录尚未建立，shell 重定向即 exit 1，Go 未运行；建立自己 evidence 目录后重试。 |
| 首次工具链前置失败 | go launcher 在 GOSUMDB=off 下拒绝 toolchain module 验证，exit 1；未运行测试、没有下载。改用发现的已缓存 Go1.26.8 绝对二进制 + local 后解决。 |
| 首次实际 Go 运行 | 2 顶层 / 3 叶子全部通过，exit 0，1.691s；未发生初始编译或业务断言失败。 |
| 原版本最终重复 1 | 增加持久事件计数与旧宿主 wait result oracle 后，2 顶层 / 3 叶子全部通过，exit 0，1.884s。 |
| 原版本最终重复 2 | 同样 2 顶层 / 3 叶子全部通过，exit 0，1.595s。 |
| Origin 保真修正后 mkdir 重复 1 / 2 | 原断言保留并增加有效 token + 恶意 Origin start 拒绝403/零锁零core；每轮仍2顶层/3叶子，exit0，1.673s / 1.579s。 |
| Origin 保真修正后 kernel-fd 重复 1 / 2 | 每轮1顶层/2叶子，exit0，1.500s / 1.527s。 |

原始本机日志与 overlay JSON 由目录内 [.gitignore](<.gitignore>) 排除，不公开私人绝对路径/本机 proxy；可提交的 [summary](<evidence/summary.txt>) 保留每次失败及精确 timing，不用清洗来删失败历史。

通过 gofmt、shell syntax、node syntax、自有文件 diff/空白检查；全部相关后台 job 已收集。没有运行上游全套、race（本轮固定 CGO=0）、其他 OS、真实 Mihomo、真实账号或实际安装。Windows job / Linux session 行为仅源码审计，不从本 macOS 运行推广为跨平台实测。

## 独立 kernel-fd 候选：Darwin + Bun fake only

在上述 mkdir 反例完成后，另获批小候选；参考 root 的 [机制探针](<../kernel-lease/probe.mjs>)，没有修改它。新增独立 [kernel fixture](<kernel-fixture/server.mjs>)、[flock 封装](<kernel-fixture/lease.mjs>)、[runtime](<kernel-fixture/runtime.mjs>)、[Bun fake core](<kernel-fixture/core.mjs>) 与 [Go overlay](<p0_host_kernel_fd_test.go>)。原 mkdir fixture、2 顶层 / 3 叶子所有断言原义保留。

- FFI 只加载 Darwin libSystem `flock(LOCK_EX|LOCK_NB)`，失败直接拒绝，不降级。持久文件只 `O_NOFOLLOW` 打开，检查自己私有目录与 regular file/UID/mode/nlink；合作同 UID 模型不变，不是恶意文件系统防护。
- `node:child_process.spawn` 的 stdio fd3 保留 IPC，numeric extra fd4 继承锁的 open-file description；spawn 成功父进程仅 close 自己 fd，**从不 LOCK_UN**。Bun fake core 必须实际 `fstat(4)`，核对持久路径同 dev/inode 后才 IPC ready。父副本已关闭时，Go contender 对同 inode Flock 确认仍被 live core 排斥。
- 没有 unlink/替换 inode、PID 接管、helper、supervisor、daemon 或服务。stop 沿既有 FakeRuntime 的自有 ChildProcess handle 等待退出；最后一个继承 descriptor 随 core 退出而关闭，不依赖 host 模块异步退出清理。
- 两个 fixture 代理均保留 Origin 与预检请求头，不把被拒绝的来源翻译成 absent；原 control 认证/来源政策未改。有效 token + 恶意 Origin 的明确 start 实测 403/bad_origin、无 core 且不创建 lease inode。只验证 direct HTTP，无 browser/native 声明。

候选每轮 **1 顶层 / 2 叶子**，单独 Go 进程：

| 分支 | 实际验证范围 |
| --- | --- |
| running SetOptions | stock sweep 令旧 fake core 真退出；新 host 没有自启（starts=0）；只有明确 start 才成功锁住**同一持久 inode**；live core 再次排斥 Go contender，明确 stop 后同 inode Go Flock 成功。事件 loaded=2 / started=2 / stopped=1。 |
| running EndHosts | stock sweep 后旧 fake core 真退出；Go 仅探自己持久 inode，Flock 成功。Warm 依然拒绝，不重置 ended，不声称新 Magpie 进程恢复。事件 loaded=1 / started=1 / stopped=0。 |

```sh
bash spikes/p0/host-lease/run.sh mkdir
bash spikes/p0/host-lease/run.sh kernel-fd
```

两套 runner filter 分开执行，避免旧 EndHosts 全局状态影响新 suite；各自保持 `-count=1`，重复使用全新 Go 进程。

**本结果只证明这一个明确保留 fd4 的 Bun fake core**。没有真实 Mihomo 的 FD 保持/内部重启/子进程行为证据，不能据此宣称对真实内核、Linux/Windows、跨 Magpie 主进程恢复或产品兼容性已验证。精确重复次数、timing 与失败历史见 [summary](<evidence/summary.txt>)。

## 停止点

到此冻结 fake-only spike。**不能把 mkdir lease + stock shared host 作为具备宿主重启后可用恢复能力的产品设计，也不能把 kernel-fd 的 Bun fake 候选当作真实内核 FD 保持承诺。** 后续支持范围、生命周期边界与正式所有权架构由 root 据实另提设计和授权；本轮不越权产品化。
