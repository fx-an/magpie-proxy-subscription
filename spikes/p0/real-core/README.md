# P0-F：固定真实内核的继承 FD 与 stock 宿主生命周期

状态：**获批隔离验证及根独立复跑完成，不是产品实现、安装器或代理转发测试。** 2026-12-15，Darwin arm64。所有旧 mkdir/fake-core/native 测试保留，未修改 Magpie 源码或旧 runtime/lease/control。根另修正旧 web canary 的证据措辞/注释，不改变其行为。

## 结果与严格边界

官方 **Mihomo v1.19.35 darwin arm64** 的本次限时运行，满足下列组合证据：

1. 模块加载、只读 status 不启动内核，不创建 lease inode。
2. 明确 start 后，真实内核通过随机 secret 的回环 `GET /version` 返回固定版本，已有配置解析完成日志且 child alive。父 Bun 已关闭自己的锁 fd，并通过本进程 `/dev/fd` + `fstat` 确认**没有任何同 dev/inode 的 descriptor**；独立 Go contender 对同 inode `flock` 返回 `EWOULDBLOCK`。
3. core running 时真实 stock `SetOptions` 替换宿主，旧内核退出，新宿主 remains stopped/starts=0。再次明确 start 能使用**同一持久 inode**；明确 stop 等自有 child 退出后，Go contender 可获取锁。
4. core running 时真实 `EndHosts` 令旧内核退出，同 inode 可锁；当前 Go 进程 `Warm` 仍拒绝。没有复位 ended，没有新 Magpie 主进程恢复声明。

这填补了 E 的“Bun fake 特意保留 fd4，而真实内核是否保留未知”的**一个固定二进制 / OS / 合成配置缺口**。不能推广到其他 Mihomo 构建、平台、内部升级/重启、长期运行、真实订阅、数据转发、parser 兼容性、账号绑定或产品恢复。原 mkdir 的 stale-lock 反例没有被修改或推翻。

## 官方资产与执行门禁

- [官方资产 API](https://api.github.com/repos/MetaCubeX/mihomo/releases/assets/869492457)，asset ID `869492457`。
- [固定下载](https://github.com/MetaCubeX/mihomo/releases/download/v1.19.35/mihomo-darwin-arm64-v1.19.35.gz)，gzip **20,665,854 bytes**，SHA-256 `82964a173f0c8741e22cf361dd9b78da1e8840c02ec0a1af6b5aa849a684aed7`。
- 限量单 gzip member 解压，不接受第二 member / trailing data，输出上限 128 MiB；实际 **56,733,090 bytes**，thin Mach-O arm64，解压 SHA-256 `059cdc6ea7b10b4fdbf61be6541160a833a095f53ba1618aec3363a8c37c0f05`。
- 独立临时 HOME/CWD/XDG、5 秒 `-v`：`Mihomo Meta v1.19.35 darwin arm64 with go1.26.12 Sat Dec 12 09:38:19 UTC 2026`，tags `with_gvisor`。该构建的 Go1.26.12 不应混同于测试 runner 的缓存 Go1.26.8。

[prepare.py](<prepare.py>) 只下载此固定公开 URL，使用 `scutil` 当前配置的 HTTPS proxy、正常 TLS 验证、仅 HTTPS redirect、精确大小上限与 SHA 校验；不猜 proxy、不换源、不装依赖、不从源码构建。已存在文件先查非 symlink / regular file，并验证内容；有效文件复用，未知/不匹配文件拒绝覆写。缓存与二进制均忽略提交。没有 xattr/codesign/Gatekeeper 绕过、系统安装或服务注册。

首次 prepare 在下载完成后因本机 Python 没有 `hashlib.file_digest` 失败；改成兼容的流式 SHA 后，对原 completed partial 先验证精确 size/hash 再复用，**没有第二次资产下载**。原始失败保留于本机忽略日志，公开 [summary](<evidence/summary.txt>) 保留其事实，不删失败历史。

## 配置先审计，不能只靠 geo-auto-update=false

只定向读取固定官方 tag 的七个初始化源码文件，没有拉完整 repo 或编译。审计范围包括：

- [main](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/main.go)：`-v` 早返回；env 可注入 `CLASH_CONFIG_STRING` / post-up/down 等，所以真实子进程使用严格 env 对象，**不继承 process.env、CLASH_*、代理或 DYLD 环境**。
- [config.Init](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/config/initial.go)：提前创建自己的明确 `-f` 配置，避免生成默认 mixed-port 配置。
- [config parser](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/config/config.go)：Geo 相关规则与 DNS fallback 会触发 lazy geodata；本例仅 `MATCH,REJECT`，无 providers、sub-rules 或 Geo matcher，DNS disabled、无公网 nameserver/fallback/policy，fallback-filter.geoip=false、redir-host、不启 fake-IP。
- **重要失败调查**：同一 parser 的 1469–1470 行在 DNS disabled 时仍拒绝 empty default-nameserver。最初 fixture 的全空建议过严，真实 core 提前退出。修正为一个 inert 数值回环 `127.0.0.1:1`，并非恢复默认公网 DNS；DNS listener 仍关闭，不发业务查询。两次失败与诊断、之后成功完整保留。
- [geodata 初始化](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/component/geodata/init.go)：调用 Geo init 时可能下载，不能仅用 auto-update=false 当充分证据。此例无触发规则，Geo URLs 也显式空，不保留默认官方下载源。
- [executor](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/hub/executor/executor.go) 会调用 UI updater；[实际 UI updater](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/component/updater/update_ui.go) 51–88 行只有 external-ui / external-ui-name 非空才 autoDownload。这里 external-ui/name/url 全空。
- [hub](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/hub/hub.go)：controller 可先于 executor 完整应用。ready 除端口外，还要求日志已显示 `Initial configuration complete`、固定版本、100ms 后仍 child alive 与无异常初始化观察。但这个日志来自 **config parser 末尾**，不是 executor 全部应用完成；本次没有 `GET /configs` 最终只读读回，不宣称所有运行时配置已经独立观测确认。

以上无 configs 读回是交接前轮次的限制。**根最终版**追加固定内部 `GET /configs`、8192-byte 响应上限和一般设置核对：ports0、TUN/Tuic/IPv6/Geo-update 关闭、Geo URLs 空，以及非默认 keep-alive-interval=37。读取字段直接来自 executor getter，仅输出 `generalConfigurationObserved` 布尔结果，不导出完整响应或开放任意 controller 转发。它补充一般设置证据，仍不证明 DNS 等未暴露字段、全部异步初始化或代理转发。每次 start 清空旧 child 日志/观察状态，避免沿用上次解析日志。HOME/XDG/TMPDIR 均为本次私有 home，结束时也要求 home 为空。

真实配置位于 [runtime fixture](<fixture/runtime.mjs>)：所有 proxy ports 为 0；DNS/TUN/NTP/sniffer/IPTables/Tuic、Geo 自动更新关闭；无 listeners/tunnels/providers/外部规则/公网探测；无 external UI；只有随机回环 controller + 随机 secret。程序的固定控制面仅 status/start/stop，**不提供任意真实 controller API 转发**。未写系统代理/TUN/NTP 或用户 Magpie 配置。

有下载字样、异常初始化文件或输出上限等会令本例拒绝，并停自己的 child；本次成功 run 没有这些观察。**这是源码审计 + 限定配置 + bounded 日志/文件观察，不是强 OS 网络沙箱，也不宣称监控证明所有可能底层网络 syscall 为零。** 业务请求只有固定回环版本探针与 fixture 控制。stock Go TestMain 的 catalog 外网企图由原 offline guard 拒绝；stock 仍可检测系统 proxy，但真实内核 env 不继承它。

## 锁与进程归因

只读复用已审查的 [Darwin descriptor acquisition](<../host-lease/kernel-fixture/lease.mjs>)，FFI 失败直接拒绝，未更改它。真实 Mihomo 不可改，因此不能用 fake 的 `fstat(4)` 自证方式。

[新 runtime](<fixture/runtime.mjs>) 采用 numeric stdio 将同一 open-file description 传入真实 child fd4（fd3 ignore，无假 IPC）；spawn 成功后父仅 close，绝不 `LOCK_UN` 或 unlink。父本进程 `/dev/fd` oracle 先确认能看见原 fd，再于 spawn-close 后、版本 ready 后各枚举并 fstat，要求匹配 dev/inode 数量为零；Go test 的独立 fd contender 才能把 `EWOULDBLOCK` 归因为仍存活的真实 child，而非父隐藏 dup。

每个自有 core 最多 30 秒，readiness 5 秒；明确 stop 仅发信号给自有 ChildProcess handle，等退出最多 3 秒后只对同 handle SIGKILL fallback，最终等待有界。没有杀父制造孤儿、PID 接管、任意进程 kill、helper/supervisor、daemon 或系统 service。stock host session 负责宿主退出时的子树清理。本次两分支 stock old-host wait 都是 nil，不能写成“宿主一律被 SIGKILL”；stock 正常退出后的 Tree sweep 仍会结束 core。

此锁仍是**合作同 UID、私有文件系统模型**，不是恶意同 UID 文件竞态防护。inode 生命周期不靠删锁接管；最后一个继承 fd 随 core 退出而关闭。Go 自动清理整个自有 temporary fixture，不是产品恢复。

## 验证与复现

只在获批的 Darwin arm64 环境、已有 Bun1.4.2 / Go1.26.8 cache 上运行：

```sh
P0_ALLOW_REAL_CORE=1 python3 spikes/p0/real-core/prepare.py
P0_ALLOW_REAL_CORE=1 bash spikes/p0/real-core/run.sh
```

两个入口都要求单独授权后的显式 opt-in，缺少时 exit2、未下载/执行 core。prepare 的重定向仅允许 HTTPS 官方 GitHub/CDN host。runner 不再下载资产，缺缓存/校验失败就拒绝；离线 Go cache、`-mod=readonly -tags nogui`、CGO=0。Go overlay 只增加 [新的测试文件](<p0_real_core_test.go>)，不替换 stock 机制。每次 before/after [snapshot](<snapshot.py>) 检查 **479 个选定文件**：stock internal/plugin、internal/proc、根 go.mod/go.sum 与旧 host-lease/kernel-lease/runtime 源，未把这一集合扩大说成上游全部文件。

| 实际运行 | 结果 |
| --- | --- |
| 首次 full attempt，10:18:39 UTC+08 | 1 顶层 / 1 叶子实际执行，start=500，exit1，1.704s；first-failure 后没有继续第二分支。 |
| 增加诊断，10:19:34 | 1 顶层 / 1 叶子，core 提前退出；父 fd 确已关闭/匹配数0，但尚不能判 FD retention。exit1，1.604s。 |
| 修正 loopback-only parser 配置，10:20:31 | **1 顶层 / 2 叶子通过，exit0，1.725s**；test 总1.13s，options0.86s、EndHosts0.26s。479 hash 前后相同。 |
| 根加入 executor 一般设置读回后独立跑，10:27:22 | **1 顶层 / 2 叶子通过，exit0，1.659s**；test0.98s、options0.72s/EndHosts0.25s。479 hash 相同。 |
| 根最终 guarded/private-TMPDIR 版本，10:29:07 | **1 顶层 / 2 叶子通过，exit0，1.527s**；test0.94s、options0.68s/EndHosts0.25s。479 hash 相同；[脱敏完整捕获](evidence/root-final.txt)。 |

没有编译失败，没有把首次运行失败隐藏为“一次即成功”；也没有为通过而放宽 FD 绿条件。交接前一轮成功，根两个有明确审查增量的独立跑，不称长期/高并发 campaign。guard 两个拒绝控制各 exit2；根 prepare 用有效缓存再次 SHA/解压/-v 验证通过、没有联网。原始日志 / binary / source cache / absolute-path overlay/hash JSON 不公开提交；[summary](<evidence/summary.txt>) 不含私人路径、secret/token 值、PID 或本机 proxy 值，保留全部失败与已记录精确时间。

不在范围：真实订阅/账号、代理转发、健康/出口、配置写入、安装、长期可靠性、其他 OS/构建、真实主进程重启后恢复。由 root 独立复核与复跑后，另行提出设计与后续授权，不把本 spike 当产品实现。
