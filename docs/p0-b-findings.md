# P0-B：公开 DTO、跨进程租约与真实页面引导

状态：**隔离证据已取得；原定通用无损绑定路径不能据此放行，下一步需要产品边界决策。** 日期：2026-12-14。

## 1. 不只是“还没测”：公开展示值会丢失模型选择来源

[DTO-only 探针](../spikes/p0/admin-api/p0_proxy_dto_test.go) 的保存请求只来自正式 GET，不借用内部存储真值。Codex、Claude、自定义供应商各四种基本模型状态，共 12 个场景均保留了夹具所有非目标字段。

也修正了一个错误猜测：公开字段 `chosen` 能区分“自动选择”和“显式选中全部”，不能因为 `models` 是展示数组就断言模型选择无法重建。

但更精确的反例实际成立：

1. 原列表只有 A，用户显式选 A，内部保存 `Models=[A]`、`PickedFrom=[A]`。
2. 列表新增 B，Magpie 自动纳入新模型；正式 GET 显示 `chosen=[B,A]`。
3. 后台用此 GET 重建表单，即便代理值保持不变，也把保存状态变成 `Models=[B,A]`、`PickedFrom=[B,A]`。
4. **保存前后整个 provider GET DTO 完全相同**，不是只比较部分字段或删除易变字段。
5. B 后来从列表消失：原状态不再暴露 B；被回写的状态仍把 B 当作显式自定义模型保留。

这证明该快照没有足够信息区分两种后续行为不同的原始配置。不能用“保存后 GET 一样”证明完全无损；继续增加字段映射不一定能补回不存在的来源信息。

对固定 SHA 的正式白名单、keys/login 写分支与其他无秘密元数据读取形状审计，未找到现成账号代理专用 setter 或原始 Models/PickedFrom 读取入口；候选窄路由返回 404。未调用凭据导出、供应商刷新或真实登录来绕开。结论限于**被审查版本及该 GET→save 路径**，不是“所有可能正式 API 永远不可行”。细节、源码锚点与失败假设更正见 [API 实验记录](../spikes/p0/admin-api/README.md#p0-b-public-dto-only-editor-reconstruction-2026-12-14)。

此外，P0-A 证实的最小保存破坏设置、跨客户端整图丢更新仍存在，内部串行/读回不会创造 CAS。

## 2. 跨进程排他性组件通过，但保守锁不能自动崩溃恢复

[租约组件](../spikes/p0/runtime/lease.mjs) 使用私有目录的原子 mkdir 与随机 owner nonce。8 个独立合成进程竞争，恰一个获锁并启动一个假 child，7 个失败且没有启动副作用；正常停止/释放后另一个进程可获取。

旧 handle、不同 nonce、目录代次替换、损坏/缺失元数据和额外文件均拒绝清理。未显式启动的 CLI 式合成 worker 不取锁、不生成 child。崩溃残留一律拒绝猜测夺锁，不探 PID、不杀未知进程。

代价也明确：崩溃/部分写入会留下阻止重启的残留，**没有证明自动恢复**。它只针对合作进程，未接入真实 Magpie host/CLI，不防恶意同用户的全部文件系统竞态。详见 [组件说明](../spikes/p0/runtime/README.md#p0-b-separate-conservative-cross-process-lease-experiment)。

## 3. 真实 Magpie 页面引导已实际打通一条路径

[页面集成探针](../spikes/p0/page-bootstrap/README.md) 通过 overlay 使用实际 Handler、前端资源、iframe、bridge、options 处理器、service 反代和真实 Bun 宿主，在独立临时 profile 中运行。

- 初始空 token → 页面生成控制 token → 实际 options.set → 共享 host 重启 → 页面重载并导航 service → 正确 bearer 工作、错误 token 被拒。
- parent 核对实际来源 iframe 与 opaque origin；fragment 在 Chromium 中成功移除；后台合成 admin canary 不进入页面/插件 options。
- 明确点击启动、停止只控制假内核；之后修改 options 的 generation，重载主页面并重新打开插件，确认后台实例标识改变，保留 token 可再次鉴权，且未自动启动假内核。
- 新宿主上的 start/stop 也通过；浏览器空间、HTTP 服务和 Bun host 已关闭，Go 测试退出 0。

这是实际 Magpie web 引导的一条集成证据，不是之前纯 HTML sandbox 模型；但多页面首次初始化竞争、native WebKit、远端 web、无需重开的自动恢复、租约与活内核崩溃恢复仍未验证。

## 4. 集成复跑

| 检查 | 本轮结果 |
| --- | --- |
| 管理 API 全部探针 | 10 顶层 / 26 叶子通过，5.512s；最终组合再 `-count=3` 全通过，14.120s；包含负向反例 |
| control + 独立 lease | Node 23/23，Bun 23/23；无跳过 |
| 选定上游 host/gateway/gui | 14 顶层通过 |
| 真实页面/宿主浏览器探针 | 断言通过，Go exit 0；235.042s 含交互等待 |
| 格式、语法与文档 | gofmt、JS/shell 语法、diff 空白检查通过；31 个本地文档链接有效，未检出个人绝对路径或 GitHub 凭据 |

## 5. 决策门禁：不偷偷改变安全承诺

**当前不开始正式绑定功能。** 保持现有“不读真实 AI 凭据、不直接改配置文件、不转成手工关联”的边界。

后续两条方向需要项目所有者选择，尚未采用：

1. **优先保持无损写入：先隔离验证兼容 Magpie 的窄原子代理接口。** 不需等待主仓库 PR，也不安装到日常环境；但产品可能需要包含该接口的兼容构建，不能宣传成对原版 Magpie 即装即用。这是架构边界变化，不在现有探针中擅自实施。
2. **优先保持原版 Magpie：论证明确受限的首版。** 只考虑能够证明保真的配置，不支持的状态在插件内拒绝写入；外部并发仍不能承诺 CAS。没有证据前不预先宣布哪些状态安全，不要求用户清空模型设置来迎合适配器。

也可以暂不扩大范围。任何选择都不代表已批准发布、升级用户 Magpie、创建真实 key 或改真实账号代理。
