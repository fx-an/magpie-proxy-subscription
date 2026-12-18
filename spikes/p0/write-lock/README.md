# P0-H 跨进程写锁和中断核对

2026-12-15，macOS ARM64，Bun 1.4.2，Go 1.26.8，Magpie 固定源码 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`。使用临时 HOME、合成 Codex 登录和原版管理处理器。没有安装插件或访问真实账号。

## 复跑

在仓库根目录用已有工具链和固定源码缓存运行。第一条只测 H，第二条合并 A–E、G 和 H 的管理接口用例。P0-F 的真实内核不在这条命令里。

```sh
bash spikes/p0/write-lock/run.sh -count=3
bash spikes/p0/write-lock/run.sh -run '^TestP0Proxy(Binding|DTO|Guard|Scope|Gemini|Key|KeyPlans|Plugin|Isolated|Copilot|ChatGPTAPI|Cycle|WriteLock)' -count=3 -timeout=6m
```

## 实测结果

| 运行范围 | 每轮顶层 / 叶子用例 | 三轮耗时 | 本地日志 |
| --- | --- | --- | --- |
| H 专项 | 2 / 10 | 12.715 秒 | `runtime/p0-h-reconcile-repeat.log` |
| 管理接口 A–E、G、H | 33 / 170 | 160.489 秒 | `runtime/p0-h-final-combined.log` |
| 管理接口 A–E、G、Gemini、H | 34 / 174 | 155.517 秒 | `runtime/p0-h-gemini-combined-repeat.log` |
| 管理接口 A–E、G、Gemini、Key、H | 35 / 182 | 159.005 秒 | `runtime/p0-h-key-combined-repeat.log` |
| 管理接口 A–E、G、Gemini、Key、Plugin、H | 36 / 190 | 165.352 秒 | `runtime/p0-h-plugin-combined-repeat.log` |
| 管理接口 A–E、G、Gemini、Key、Plugin、隔离 Claude 双登录、H | 37 / 191 | 165.275 秒 | `runtime/p0-h-isolated-dual-combined-repeat.log` |
| 管理接口 A–E、G、Gemini、Key、Plugin、隔离 Claude 双登录、Copilot、ChatGPT API、H | 45 / 201 | 182.172 秒 | `runtime/p0-h-chatgpt-combined-repeat.log` |
| 管理接口 A–E、G、Gemini、Key、KeyPlans、Plugin、隔离 Claude 双登录、Copilot、ChatGPT API、H | 46 / 211 | 190.804 秒 | `runtime/p0-h-key-plans-combined-repeat.log` |

三次合并运行均正常退出。逐项核对运行和通过记录后，每个用例都执行了三次，无跳过。外部写入被覆盖的反例在每轮都复现。日志保留在忽略目录中。

## 如何验证

[测试驱动](p0_proxy_write_lock_test.go)通过管道控制多个独立的 [Bun 进程](worker.mjs)。每个进程运行[写锁逻辑](write-lock.mjs)，由 Go 测试在各步骤调用正式 GET 和 save 处理器，计算公开快照摘要并独立检查实际存储和代理选择。管道只传固定状态、随机操作编号和摘要。测试用明确的读写顺序制造竞争，无需猜测等待时间。每个子进程最多运行 15 秒。

每套配置在单独私有目录内复用 [Darwin 文件锁实现](../host-lease/kernel-fixture/lease.mjs)。目录与内核租约隔离。抢锁失败立即退出，不排队自动重试。拿锁后重新读取，预览有变化即拒绝。调用保存前以独占创建方式写入权限为 `0600` 的 `write.pending`，同步文件内容。文件只存版本、操作编号、原快照与预期快照的 SHA-256。只排除公开响应中的 `egress`。成功核对后删除本次待核对记录，锁文件始终保留。

| 场景 | 已验证的结果 |
| --- | --- |
| 两个写入方 | 持锁期间同进程重复请求和另一个进程均不能进入。第二个进程的旧预览被拒，重新预览后各保存一次，两个账号的修改均保留 |
| 写待核对记录前退出 | 系统释放锁，后续进程可以正常核对和保存 |
| 已写记录、尚未提交时退出 | 新进程看到旧值，保留记录并暂停。仅凭旧值无法排除迟到的请求 |
| 已提交、确认前退出 | 新进程只读核对。过期编号被拒。匹配本次编号且再读仍符合预期时，只清理待核对记录，恢复写入资格 |
| 模拟响应丢失 | 核对时符合预期，但确认前另一个账号被改动。第二次读取发现差异，保留记录和外部值 |
| 保存后、读回前有外部修改 | 标为未知，重新检查提示冲突，无重试或补偿写入 |
| 最后重读与提交之间有外部修改 | **保留反例**。不使用锁的客户端已写入 B，插件保存 A 时覆盖了 B，写后公开快照仍与预期相同 |
| 目录权限过宽、两个独立目录、待核对记录残缺 | 分别验证拒绝写入、独立互斥范围和损坏记录阻止后续提交 |

## 恢复边界

`inspect` 只读核对。匹配预期时返回操作编号后释放锁。`confirm` 模拟用户明确确认，重新取锁、检查编号、再次读取，符合预期才清理记录。两个操作都没有保存入口。`observed` 只说明公开配置符合预期，不能证明是哪一次请求写入、代理健康或网络路径。

本探针选择同一配置整体暂停写入。遇到原值、其他值、损坏记录或无法读取时继续暂停。正式后台还需安全处理长期未决请求、记录修复和用户选择保留外部修改的流程。不能通过超时删锁或自动重放解决。未测试断电、系统重启、真实宿主目录映射、网页确认界面、其他操作系统或恶意的同用户进程。摘要只用于比对，不能重建原代理，也不能替代产品中的受保护存储。
