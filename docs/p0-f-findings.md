# P0-F：固定官方 Mihomo 的隔离生命周期探针

状态：**已获单独授权并完成真实二进制及根独立复跑；不是产品安装器、代理转发或发布批准。** 2026-12-15。

## 1. 授权与实物核对

所有者明确选择“允许固定官方内核的隔离验证”，仅针对官方 v1.19.35 macOS ARM64，临时目录、本地合成配置和有界执行。不得把该决定扩大为真实订阅/账号、系统代理/TUN、常驻服务或对现有 Magpie 的安装。

使用 [固定资产元数据](https://api.github.com/repos/MetaCubeX/mihomo/releases/assets/869492457) 与 [官方发布](https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.35)：gzip 精确 20,665,854 字节，SHA-256 `82964a173f0c8741e22cf361dd9b78da1e8840c02ec0a1af6b5aa849a684aed7`。本轮下载实物大小与摘要一致；单文件 gzip 限量解压后 56,733,090 字节，thin Mach-O ARM64，摘要 `059cdc6ea7b10b4fdbf61be6541160a833a095f53ba1618aec3363a8c37c0f05`。

准备脚本初稿使用本机 Python 3.10 没有的 hashlib.file_digest，下载完成后校验阶段失败，没有解压/执行。改为流式 SHA 后只复用已完成的受控 partial，不重新下载或盲覆盖。随后严格临时环境中限时 `-v` exit 0：Mihomo Meta v1.19.35 darwin arm64，Go 1.26.12、with_gvisor。版本输出不是源码/签名证明，也不代表任何代理功能通过。

## 2. 执行前定向源码审计

只读取固定 tag 的相关源码到忽略缓存，不编译或改动它；raw URL 直连超时后使用同一官方 GitHub contents API 的 raw 响应，没有换代码来源。

- [main.go](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/main.go#L60-L77) 从 CLASH_CONFIG_STRING、CLASH_OVERRIDE_*、CLASH_POST_UP/DOWN 等环境变量设置参数默认值。只给 `-d/-f` 不够；子进程必须显式环境白名单，不能继承用户配置、代理或 DYLD 注入。
- [config.Init](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/config/initial.go#L12-L31) 缺配置时会创建 mixed-port 7890 的默认文件。探针预先创建自己的私有配置，全部代理端口关闭，仅保留随机凭据的回环控制器。
- [geodata.Init](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/component/geodata/init.go) 在按需加载缺失库时会下载；关闭 geo-auto-update 本身不阻止这些分支。没有 GEO 规则/providers、关闭 DNS/NTP/TUN/探测，并清除外部资源地址。
- [UI updater](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/component/updater/update_ui.go) 的自动下载也须独立排除；external-ui、external-ui-name、external-ui-url 全空，不能只关地理更新。
- [DNS parser](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/config/config.go#L1417-L1473) 即使 enable=false 也要求非空 default-nameserver。根最初建议全清列表过严；定向复核后改为不监听服务的 loopback 地址，仍禁用 DNS、不保留默认公网 DNS。

这些是限制明确测试输入的依据，不是系统级网络沙箱或全程序无网络证明；异常初始化/下载迹象须失败，不通过放宽条件让测试变绿。

## 3. 如何才算验证真实 FD 保持

假 core 会主动 fstat(4)，真实二进制不可为了测试改造。必须同时观察：父进程能枚举原同 inode FD、spawn 后只 close 且自己的 `/dev/fd` 中没有同 inode 隐藏副本；真实进程仍存活、私有控制器版本及一般设置读回得到核对；独立 Go 竞争者对同 inode 得到 EWOULDBLOCK。仅“父进程 close 调用了”或“一个端口已监听”不够。

实际 stock options replacement/EndHosts 后，核对自己的旧子树退出和同 inode 可重获；新宿主默认 stopped，只有明确 start 才启动。不 kill 未知 PID、不 unlink 接管、不重置 ended、不添加撑锁 supervisor，也不推断跨 Magpie 主进程或跨平台自动恢复。

## 4. 当前执行结果

第一轮实际组合仅运行到首个叶子的 start，control 返回 500，1.704s、exit 1；增加诊断后同一失败复现 1.604s。诊断见原 FD 可见、父已关闭且同 inode 副本为 0，但真实 core 在 ready 前退出；不能据此声称 FD 保持通过或丢失。

源码确定禁用 DNS 仍须非空 default-nameserver 后，仅修正为 inert loopback 输入并保留失败历史。该版 1 顶层/2 叶子通过，包1.725s、exit0；不沿用假 core PASS。

根审查发现配置完成日志其实来自 parser 末尾、在 executor 应用之前，因此追加固定内部 `GET /configs`：代理端口0、TUN/Tuic/IPv6/Geo-update 关闭、Geo URLs 空和非默认 keep-alive-interval=37。每 start 清空旧日志，仅返回一般设置已核对的布尔状态，不宣称全部异步初始化/未暴露字段已核对。该加强版独立通过1.659s；再加显式 opt-in、私有 TMPDIR 及空 home 核对后的最终版 **1 顶层/2 叶子通过，包1.527s、exit0**。每次479个选定文件 hash 前后相同。

实际组合已证明：打开/status 不取锁或启 core；运行时 options replacement 真正结束旧 core，新 host stopped0，明确 start 使用同持久 inode、own-handle stop 后可重获；EndHosts 真结束 core 且锁释放，Warm 仍拒绝，不复位 ended。见 [完整说明](../spikes/p0/real-core/README.md)、[历史摘要](../spikes/p0/real-core/evidence/summary.txt) 与 [根最终脱敏捕获](../spikes/p0/real-core/evidence/root-final.txt)。

两个入口缺 P0_ALLOW_REAL_CORE=1 都在任何下载/执行前 exit2；根正向 prepare 复用缓存、再次哈希/解压/-v 通过，未重复下载。尚未验证真实订阅、代理转发/出口、稳定入口切换、内部热重启、其他构建/OS、长期可靠性或新 Magpie 主进程恢复；这不是可用插件发布。

最终复核再把全部14,240个官方归档普通文件与 stock 缓存逐字节比较，归档 SHA 和源码均不变。Python 校验入口显式拒绝优化模式，防止 `-O/PYTHONOPTIMIZE` 悄悄关闭断言；该负向控制在任何下载/执行/快照写入之前 exit2。后续应收敛首版支持范围与资源预期、确认设计，再写正式实施计划，不以本次 PASS 继续无限扩大探针或开始未批准产品功能。
