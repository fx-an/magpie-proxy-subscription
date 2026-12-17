# P0-C：保持原版 Magpie 的受限首版论证

状态：**P0-C 隔离探针已运行，支持白名单与生产写入门禁尚未放行；2026-12-15 已确认允许原版整理旧内部记录，继续隔离验证有效设置保留。**

项目所有者已选择保持原版 Magpie，不新增主程序接口、不采用兼容分支。以下只记录公开 DTO 能证明什么、不能证明什么；不以清空设置、直接改文件或手工复制代理作为补救。

## 1. 空 chosen 是有价值的限制，但不是完整安全判据

固定源码的 `PicksOf` 在 raw Models 为空时返回原值；非空时 `withNewlyListed` 只增加或保留，不删除原 picks。因此 `chosen=[]` 可证明当前已解析的 Models 为空。但 `noModels`、`bestInFamily`、`freeOnly` 又决定空选择的含义，不能把所有空数组都称为自动模式。

本轮只论证原生 Codex/Claude、显式空 chosen 且三个模型模式标志均 false 的候选；不把它扩大为所有供应商/模型选择受支持。

两类账号各有基础与丰富设置夹具，四例的全部持久 Provider 字段均保留，仅目标代理改变；随后真实合成模型列表从 A/B 改成 B/C，编辑状态与恢复原配置（含原代理 map）的模型暴露行为相同。丰富夹具的每项值均先确认确已保存，未把种子被正规化掉算作覆盖。

源码审计发现 P0-B 的基础表单还遗漏四个合法原生设置：`pinUpstream`、`unredacted`、`countFree`、`billing`。它们需要从公开 GET 明确传回，否则默认零值会被保存。其余众多账号模型、整数精度 caps、窗口、路由及限额设置由 handler 强制取旧值，反而应省略，不能把展示用的浮点 cap 比例当作 raw 数据回灌。

## 2. 原始隐藏状态不在公开拒写条件内

即使 chosen 为空，也不能由公开 DTO 排除“raw PickedFrom 非空”或“原生条目遗留了非白名单 Headers”等隐藏状态。保存会把无 picks 的 PickedFrom 置空；原生账号保存只保留其白名单字段。

**这类 raw 注入反例只说明可见性边界，并未证明当前正常原生 UI 会产生这种状态。** 当前原生模型 Fetch 也不经过一般 provider 的 dropGonePicks 路径，不能把一般供应商的历史状态直接当成正常原生可达状态。

关键取舍是：公开条件能限制当前标准配置，但无法自动判断所有手改、历史或导入状态是否存在。若产品仍承诺“任意原始持久字段只改目标代理”，仅靠当前公开接口不能证明；若采用原版正式保存的正规化语义，必须明确写进产品约定，不能悄悄换掉安全承诺。

## 3. 账号标识与冲突状态

- 不能只匹配 ID：自有 endpoint 或插件也可能占相同 ID。候选需原生 account.agent 与 ID 匹配，并排除插件 builtin 来源。
- 目标是公开 logins.user 的**完整 lower+trim 字符串**。Codex workspace/plan、Claude 组织后缀不能裁掉；显示别名不是绑定键。它是当前 Magpie 代理键，不是已公开的永久凭据 ID。
- 缺失/错型/未知字段、非空选择、非支持模式、目标不唯一等均应在写入前拒绝。
- 写前公开快照差异可拒绝，写后不满足后验或响应丢失只能记 unknown；不能自动回滚、重试覆盖，也不能称 CAS。外部客户端在最后一次读后改变配置仍可能竞态。

当前 throwaway predicate 还刻意要求代理 map 在 GET 中存在且所有键均属于当前已知登录。正式 DTO 对空 map 使用 omitempty，所以**无任何代理的首次绑定尚未准入/验证**；任意孤立旧键也会使整个供应商拒写。这是下一轮需单独论证的缺口，不要求用户先手工创建绑定或删除旧键来通过。

实测 19 类拒写与单独身份/不支持 compaction 条件在真实 save handler 前停止，save 计数为零。Codex 的当前后验可得 observed；Claude 的合法 egress 变化使当前全文后验报 unknown。响应丢失用例确实先提交再模拟丢响应；TOCTOU 用例仍会丢失兄弟更新，且事后完整公开快照可匹配。observed 因而只表示当时公开后验匹配，绝不是安全或原子提交证书。

## 4. Claude 还有主存储以外的行为

原版 `provider.Save("claude")` 成功后会同步 Claude Code 当前账号的 HTTP 代理环境。它不是插件自己直接改文件，但**仍可能改变 Claude Code 的设置及 Magpie 同步记录**，不能只对 provider 存储作比较就宣布整个路径没有别的持久变化。

- 已有用户自己的环境代理优先；SOCKS 不会被写成 Claude Code 的 HTTP 代理。
- 同步失败只记日志，provider 保存仍可返回 200，因此保存成功不能证明 CLI 路由成功。
- 正常唯一 ID 的原生配置中，公开 isolated=true 与 `ClaudeIsolated()` 同源，且 handler 保留旧值，可在没有外部并发的前提下跳过此同步。但它不提供 CAS，也不能从公开 DTO 排除异常重复 raw ID。

此外，Claude GET 的 `egress` 是所有代理 choices 的动态健康观测，不是目标代理的持久配置回读。其 cache、外部检测与全局 ways-out 策略不在旧 DTO 中；换代理后的完整新 egress 不能只从旧 DTO 推导。严格要求“全文只有 accountProxies 变化”的后验应报 unknown，不能为通过测试而悄悄忽略。未来若把健康观察与持久设置核对分开，必须明确两者各自未验证的部分。

正式 GET 还可能触发 Magpie 自己的登录记录刷新，所以“只读 API”也不等于底层磁盘完全没有副作用。本阶段所有此类文件都属于合成临时 HOME，没有读取用户的原始账号凭据。

## 5. 真实双页面首次初始化：负向边界

[浏览器驱动](../spikes/p0/page-bootstrap/race-browser.mjs) 与 [完整记录](../spikes/p0/page-bootstrap/README.md#p0-c-two-first-run-pages-are-not-an-atomic-initializer) 使用实际 Handler、bridge、options、Bun 与 service，仅控制两个真实 options GET 响应的交付时间，不模拟返回数据。

A 完成初始化后，B 在一秒限流间隔以外提交其旧空快照，实际替换控制 token/后台实例；A 的旧页面请求被拒，B 可以显式启动/停止恰一个假内核。重载并重开 A 可读取新 token，连接同一个新实例。最终断言通过，Go 包 exit 0，32.499s，任务空间与服务均已关闭。

这**不是首次初始化并发已经解决**。早期手动操作的一轮正确因五分钟未完成而退出 1，其超时后的失败请求不当作 token 拒绝证据。完整的有界驱动复跑才用于最终结论。产品仍需重连/未知状态处理，不能自动重放可能已经提交的写操作。

后续实现已把 profile 控制 token 存入 schema v6 的加密 `control_identity` 表，并以 SQLite 即时写事务确保两个独立后台进程选出相同身份。备份恢复到新 profile 会清除此身份。此举移除了“两个页面各自生成 token”的数据库层竞争，但还没有接到 Magpie 宿主和产品页面。只要页面仍以旧 options 快照整体回写，其他 options 字段仍可能被覆盖，因此不能据此改写上面的负向结论。

2026-12-17 下一轮新增 [Magpie profile manager](../plugin/src/magpie-profile.mjs)，固定从 Magpie settings directory 映射 `default` profile，不使用随 workspace 改变的 `input.directory`。同一宿主的多个页面初始化共享同一个打开 Promise；独立宿主通过私有初始化锁收敛到同一 profile，并在成功校验密钥与数据库后开放旧 profile。相关测试及回归记录见[项目进度](../PROGRESS.md#2026-12-17--p3-下一轮--magpie-稳定-profile-映射与引导安全边界)。此处只解决 profile 选择和身份首次创建的后台竞态。真实双页面 options 写入仍是整对象替换，页面尚未集成，所以首次初始化竞争仍未关闭。

另外，固定 page bridge 没有插件页面专属的秘密传递 API。Opaque origin、`Origin: null` 和 loopback `Host` 都无法确认请求者是本插件页面。故不能通过匿名 bootstrap 把控制 token 发给页面。安全闭环依赖宿主提供仅向当前插件 iframe 开放的引导调用，并避免用陈旧 options 对象覆盖其他字段。

## 6. 源码审计锚点

全部针对固定提交 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`，仅审查副本，未修改上游：

- [空 picks 与新增规则](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/provider/models.go#L2311-L2404)。
- [原生设置白名单](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/provider/provider.go#L1475-L1539) 与 [保存后的 Claude 同步](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/provider/provider.go#L1905-L1908)。
- [原始来源的正规化](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/provider/provider.go#L2009-L2024)。
- [Claude 代理环境同步边界](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/provider/claude_proxy_env.go#L91-L253)。
- [公开模型与设置 DTO](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/providers.go#L1289-L1395)。
- [账号键与登录元数据](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/provider/logins.go#L45-L105)。
- [Claude choices](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/provider/proxy.go#L98-L120) 与 [egress cache/Worst](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/egress/egress.go#L107-L153)。

## 7. 结果与下一步

| 检查 | 最终证据 |
| --- | --- |
| P0-C-only | 8 顶层 / 47 叶子通过；其中包括明确的负向边界 |
| 全管理 API 探针 | 18 顶层 / 73 叶子；根整合修正原代理 map 对照后，同进程 `-count=3` 全通过，53.851s |
| 控制通道与租约回归 | Node 23/23、Bun 23/23，无跳过 |
| 真实双页面竞争 | 有界浏览器断言通过，Go exit 0；32.499s，证明负向竞争与显式重开，不证明自动恢复 |

极小整合修正：列表演化对照最初清空代理 map，虽不参与该模型指标，却不能称为完整原配置；根审查后在编辑前克隆原 map，并恢复它再比较，最终重复运行采用修正版本。失败的 MaxImages 种子形状、合成 Claude profile 位置、workspace 假身份假设等均已调查，未当作上游缺陷，也未删除反例换取通过。细节见 [API 实验记录](../spikes/p0/admin-api/README.md#p0-c-narrow-candidate-fail-closed-states-and-whole-path-limits)。

额外只读复核没有发现可直接替代的 CLIProxyAPI 写入口：该兼容层明确只提供账号/用量读取，修改账户的路由返回 404/405；未调用凭据导出或导入来绕开。见 [固定源码范围](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gateway/cliproxy_mgmt.go#L19-L40)。这仍不是对所有可能正式工具序列的穷尽不可能证明。

**未放行正式绑定功能。** 此处提出的取舍是“原版正式保存的正规化语义，仅论证当前标准配置的有效设置保留”，而不是“任意历史原始持久字段绝不变化”。公开候选不能自动确认所有隐藏历史状态。2026-12-15 项目所有者在通俗解释后明确选择允许整理旧记录、继续验证；其授权范围见下节，不把它扩大为生产安全保证。

若继续该方向，仍要补首次无 map 绑定、保留孤立键、持久配置核对与只读健康观察分离、页面重连及宿主所有权等隔离证据。首次引导的实现须禁止页面写回 options，宿主负责打开唯一 profile 并注册后台，页面通过 parent/SDK 获取当前引导信息。native 恢复须经显式重新连接再次读取 options 和状态，且不得重放未确认操作。双页面首次打开、后台替换和宿主重启都需在真实集成探针中覆盖。普通 Claude 的客户端文件同步也不在默认授权内，不能把 provider 保存成功冒充 CLI 路由已验证。最终支持范围与正式产品实施计划另行确认；本记录不授权真实账号写入、实际内核/订阅运行或发布。

### 保存语义决策的通俗说明（2026-12-15，已答）

项目所有者先要求解释上一问；当时尚未选择，解释本身或自动继续执行的目标消息均不作同意。随后在明确的通俗选择题中选择了 **“允许整理旧记录，继续验证”**。

换代理时，现有接口更像“保存整张设置表”，而不是“只改代理这一格”。待确认的是：能否接受保留当前有效设置、但允许 Magpie 按自身规则整理旧内部记录；还是要求连未公开的历史记录也绝不能变。接受前者也不等于允许修改模型选择、重置限额、覆盖其他账号代理或改动 Claude 客户端环境；已知会影响有效设置的状态仍不能放行。

获得明确答复前未开始正式绑定实现或修改用户实际环境。答复后继续的 P0-D 仍是可丢弃隔离探针：首次空 map 绑定、孤立代理键保留、配置与健康核对分离、旧页面显式重连。最终支持范围、正式设计与实施计划仍需确认。

## 8. 2026-12-17 页面竞争的处置结论

本轮将冲突范围核对到固定 Magpie 源码 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`，结论如下。

- `SetPageOptions` 在锁内读取最新 `plugins.json`，只替换目标插件条目的整个 `Options` 对象。因此不同插件之间的 options 更新会保留彼此的数据，这不是跨插件覆盖问题。
- 同一插件的两个独立页面实例若各自读取旧 `Options` 对象，再先后调用 `options.set`，后写入会替换该插件对象中的兄弟字段。真实双页面探针已复现这个旧快照竞争。每秒一次的写入限制只是节流，不提供合并或比较交换。
- 每个 parent document 只复用自己窗口中的页面 iframe。另一个浏览器标签页或窗口有独立的 parent 和页面状态。`keepAlive`、隐藏 Magpie 导航和桌面应用的单实例设置都不能提供跨窗口页面独占。
- 固定 SDK 没有面向当前插件 iframe 的秘密引导方法。Magpie 可把 `Origin: null` 或 opaque origin 用于 iframe 传输和 CORS，但它们不能证明请求来自本插件页面。loopback `Host` 也不能认证客户端。因此不能用只检查这些值的路由向页面发放后台控制 token。

固定源码的相关实现可直接复核：

- [`SetPageOptions`](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/page.go#L384-L424) 锁内读取最新配置，再只替换目标插件的 `Options`。
- [页面 options API](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/pluginpage.go#L661-L704) 接收整份 options 对象，[每秒写入限制](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/pluginpage.go#L707-L721)只做节流。
- [父页面 iframe 复用](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/assets/pluginpages.js#L89-L114)以当前 document 的页面状态为范围。
- [SDK bridge](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/pagebridge.js#L206-L237)提供 options、read 和 theme 等调用，没有秘密 bootstrap 方法；[页面 read 权限清单](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/page.go#L98-L100)也声明当前可读项不携带秘密。

现有限制内的产品策略是把 profile 数据库作为运行身份、运行状态和用户设置的唯一写入来源，产品页面不调用 `magpie.options.set`，也不把 token 放进 options。这样可以避免本插件制造旧 options 快照写竞争，但不会改变 Magpie API 对其他调用方的整对象替换行为。单窗口页面复用只能作为宿主已有行为，不能作为全局单实例保证。

**P0 处置结论。** profile 映射和首次身份选举的后台工作已通过既有测试。P0 调查和架构决策在现有范围内收敛。固定上游没有安全页面引导能力，所以当前不接入或放行产品管理页面。P0 产品验收仍未通过，双窗口产品接线、产品 native 重连和宿主重启恢复均未验证。已有 native fixture 的显式重连结果只属于探针证据。

重新打开页面集成的门槛是 Magpie 提供并在 web 与 native 验证只对已识别 iframe 交付的受信 bootstrap 能力。产品接线后还须通过两个独立页面读取同一 profile 身份、无 options 写入、旧页面明确重连以及 native 宿主重启恢复测试。只有在产品另有“同一 profile 同时只允许一个控制页面”的需求时，才需要再设计带过期与 fencing 语义的共享租约；单页约定不能替代它。
