# 兼容性证据的含义与缺口

状态：**源审计记录，不是最低版本或发布支持声明。** 2026-12-15。

## 已知的测试基线

P0 使用官方固定归档 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`，归档 SHA-256 为 `26d762f18e75280640f3a8943781d26a889d15b58266030ca0be2794d39108a3`。根在 P0-E 中对比全部 14,240 个归档普通文件，缓存 stock 源码均字节相同；Go overlay 只增加测试文件，不替换 stock handler 或模块。

因此可以说“这个固定源码及明确测试环境中的某些路径已经验证”。不能说“用户安装的旧版本已兼容”“所有更新版本都兼容”，也不能只凭某个公开 JSON schema 相同就认证整个保存语义相同。

## 普通版本字符串不是源码认证

- stock [main.go](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/main.go#L14-L16) 的 version 默认 dev，可通过构建 ldflags 设置。
- 网关现有 [GET /api/hello](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gateway/gateway.go#L1373-L1375) 返回 name/version 字符串，不含源码 SHA、dirty 状态或构建证明。
- 已审查的 [管理 API 白名单](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/admin.go#L39-L57) 未暴露独立 build/source identity 入口；插件页面 SDK 的主题/上下文/service 也不是构建身份声明。
- [engines.magpie](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/needs.go#L11-L27) 是最低版本机制，非完整行为探针；dev 构建也不会因版本门禁被拒绝。不能把 manifest 能加载当作账号写入安全证明。

这些是当前现有路径的审计结果，不是声称任何操作序列都不可能取得更完整的构建信息。首版不新增上游 API，也不靠字符串冒充加密证明。

本轮另只读查询了 [官方 v0.1.6497 发布元数据](https://api.github.com/repos/yetone/magpie-releases/releases/482557002)：2026-12-15 发布，列出平台资产及 SHA256SUMS/签名，但其普通 release body/asset metadata 未直接命名本项目已审查的 d4ac6cbf 完整 SHA。这里只能记录“该发布存在”，不能推断它等同测试源码或把它填作最低版本。没有下载、安装或运行该 Magpie 资产；也没有据此断言其他证明路径不存在。

## 官方 v0.1.6663 发布版的源码引用核对

2026-12-18 对 Magpie 官方源码仓库和发布仓库进行了只读核对。源码仓库标签 `v0.1.6663` 指向完整提交 [`4b04acd21bd422a9d8bcf43be287d3df59b27fef`](https://github.com/yetone/magpie/commit/4b04acd21bd422a9d8bcf43be287d3df59b27fef)。发布仓库的 [v0.1.6663 发布记录](https://github.com/yetone/magpie-releases/releases/tag/v0.1.6663) 于 2026-12-18 16:37:36 UTC 发布，包含 SHA256SUMS、SHA256SUMS.sig 和各平台资产。

源码标签内的发布工作流使用当前 Git 标签名作为 REF，将其传入 `magpie-releases`。发布工作流再以该 REF 检出 `yetone/magpie`。对应的 [官方构建运行](https://github.com/yetone/magpie-releases/actions/runs/50334629656) 已完成且总体成功。macOS ARM64 作业日志同时显示 `REF: v0.1.6663` 和 `HEAD is now at 4b04acd`。因此，本次已建立官方发布标签、对应源码提交及其实际构建检出记录之间的映射，依据包括工作流和该次作业日志，不只依赖版本字符串或发布说明。该发布工作流的构建证明仍以发布仓库自己的提交为主体，不能单独将跨仓库源码身份归因给其 SHA256SUMS 签名或构建证明。

相对先前测试的上游快照 `2cf5f35ef09add4d86eb5d5bdf613897b12688be`，此发布源码前进 46 个提交。与本轮相关的变化包括 `internal/provider/keys.go` 新增 Qianwen 每 Key 登录状态，并在 Key 替换时迁移该状态；`internal/provider/presets.go` 更新 Volcengine 计划模型，并将 ModelScope 标记为具有中国区和国际区的 KeyPlans 预设。

为使探针适应上游目录扩展，KeyPlans 测试现在按被测源码的实际 preset 清单动态加入 ModelScope。固定资格源码仍运行原有十项，官方 `v0.1.6663` 源码则运行十一项。使用固定 Magpie 源码和离线网络保护，经实际管理处理器验证代理保存、Key 轮换、计划与 `AccountAdded` 保留、端点选择及过期预览拒绝。

| 被测源码 | 结果 | 本机证据 |
| --- | --- | --- |
| 官方 v0.1.6663 / `4b04acd21bd422a9d8bcf43be287d3df59b27fef` | 3 个顶层探针、每轮 33 个叶用例，连续三轮通过，0 跳过；54.645 秒 | `runtime/p0-admin-api-key-plans-release-v0.1.6663-modelscope.log` |
| 固定资格源码 / `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf` | 3 个顶层探针、每轮 30 个叶用例，连续三轮通过，0 跳过；31.804 秒 | `runtime/p0-admin-api-key-plans-fixed-d4ac6cb-release-refresh.log` |

上述运行只编译并执行隔离的 Go 测试及真实管理处理器路径，使用合成账号、合成 Key 和测试网络保护。没有安装或启动 Magpie 应用，没有访问供应商、真实账号或代理流量。它确认的是这个源码提交和所覆盖操作下的合成行为，不是产品兼容承诺或发布许可。

## 官方 v0.1.6712 发布版的源码引用与页面引导审计

2026-12-19 对官方最新发布进行了只读核对。源码仓库标签 `v0.1.6712` 的带注释标签对象 `d19e8afd2a7b24b1e24a1dfc1b5911bf56881f24` 指向完整提交 [`439ca1031225f13a4be7d0a1d193d4a31cdba325`](https://github.com/yetone/magpie/commit/439ca1031225f13a4be7d0a1d193d4a31cdba325)。发布记录于 2026-12-19 00:05:18 UTC 发布。官方发布工作流 [50412351813](https://github.com/yetone/magpie-releases/actions/runs/50412351813) 整体成功，macOS ARM64 作业日志显示检出 `v0.1.6712`、`HEAD is now at 439ca10`，并记录 Developer ID 签名、公证接受、staple 成功和 Gatekeeper `accepted`。Windows amd64 与 ARM64 的运行检查成功启动并响应网关，但两个 `Check the signatures` 步骤均为 `skipped`，不能把它们记录为 Windows 签名验证。

本版还只读审计了 `internal/gui/pluginpage.go`、`internal/gui/pagebridge.js` 和 `internal/gui/assets/pluginpages.js`。`hello` 只返回主题、页面上下文、服务地址和可见状态；窗口只接受对应 iframe 的 `postMessage`，页面 API 读取仍受声明权限限制。页面资源 token 是按插件规格计算的本次运行 HMAC，用于资源路径和页面文件隔离，没有建立它与项目 profile control token 的认证契约。`Origin: null`、sandbox iframe 的 opaque origin 和 loopback `Host` 也不能充当页面专属身份。因此本次审计没有发现可安全复用的受信 bootstrap 能力，不能用这些属性引导后台控制 token，也不能把 token 写入 Magpie options。

这次只建立了最新官方发布的源码映射和页面安全边界证据。没有下载、安装或运行官方发布应用，也没有在该发布应用中加载本插件。

源码提交 `4b04acd21bd422a9d8bcf43be287d3df59b27fef` 到 `439ca1031225f13a4be7d0a1d193d4a31cdba325` 之间，`internal/gui/pluginpage.go`、`internal/gui/pagebridge.js` 和 `internal/gui/assets/pluginpages.js` 没有文件差异。最新发布源码仍使用页面资源 HMAC、`hello` 提供的可见 service 地址及 `Origin: null` 的拒绝规则，没有增加把 profile control token 只交付给当前插件 iframe 的页面专属 API。这个结果缩小了版本差异范围，但没有创造受信 bootstrap 能力。

### 官方 v0.1.6712 源码的完整 P0-H 回归

在官方 `v0.1.6712` 源码提交 [`439ca1031225f13a4be7d0a1d193d4a31cdba325`](https://github.com/yetone/magpie/commit/439ca1031225f13a4be7d0a1d193d4a31cdba325) 上，将项目的 test overlay 应用于 stock `internal/gui`，运行完整管理接口和 P0-H 写锁选择三次。每次包含 48 个顶层探针和 216 个叶用例，均通过且没有跳过。Go 包总运行时间为 234.522 秒，日志保存在 `runtime/p0-h-key-plans-official-v0.1.6712.log`。

这次选择覆盖账号绑定、订阅、Key、KeyPlans、插件 OAuth/API 登录、Copilot 主机身份、ChatGPT API 多注册、Claude 隔离登录、读回冲突、失败状态和写锁中断。探针按官方源码的预设清单动态包含 ModelScope。比较器只排除 `Provider.Edited` 审计时间戳，其他持久化字段继续严格比较。

回归仍记录了已知的 `external-between-read-and-save` 限制。应用内写锁无法阻止锁外部写入发生在最终读回和保存之间，因此该情况不会被描述为已解决。测试使用合成凭据、临时目录和离线网络保护，没有启动 Magpie 应用、访问供应商、认证真实账号或验证代理流量。它增加的是官方源码的管理处理器兼容证据，不能认证发布应用加载插件，也不能越过页面受信 bootstrap 门禁。

### 账号绑定持久化的六平台后台 CI

账号绑定持久化修复提交 [`5531401d326afee57abbd5d6abe0bfa515ee3daa`](https://github.com/fx-an/magpie-proxy-subscription/commit/5531401d326afee57abbd5d6abe0bfa515ee3daa) 对应六平台工作流运行 [`50184206986`](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/50184206986)。运行在 2026-12-17 23:33:47 UTC 启动，23:39:33 UTC 完成，整体结论为 `success`，并返回六个成功的矩阵任务：

- `macos-26` ARM64
- `macos-15-intel` x64
- `ubuntu-24.04` x64
- `ubuntu-24.04-arm` ARM64
- `windows-2025` x64
- `windows-11-arm` ARM64

六个任务都完成了项目后台测试、原生导入/配置/运行生命周期入口和必要的安装步骤。两个 Windows 任务还完成 ACL 脚本与 Bun ACL 探针。这个运行验证的是该提交在托管运行器上的后台合成测试，不能提升为官方发布版应用兼容、页面受信 bootstrap、真实账号、真实供应商或真实代理流量证据。

### 官方源码完整 P0-H 回归

官方源码的完整管理接口与 P0-H 写锁选择在统一持久化比较器排除新增
`Provider.Edited` 审计时间戳后重新运行。该字段会在用户保存时推进，不能
作为其他配置字段保持不变的断言。比较器仍严格检查其余所有持久化字段。

| 被测源码 | 结果 | 本机证据 |
| --- | --- | --- |
| 官方 `v0.1.6663` / `4b04acd21bd422a9d8bcf43be287d3df59b27fef` | 连续三轮通过，48 个顶层、每轮 216 个叶用例，0 跳过；234.820 秒 | `runtime/p0-h-key-plans-official-v0.1.6663-fixed.log` |
| 固定资格源码 / `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf` | 连续三轮通过，48 个顶层、每轮 213 个叶用例，0 跳过；203.640 秒 | `runtime/p0-h-key-plans-fixed-after-edited.log` |

两次运行都保留了 `external-between-read-and-save` 的 `LIMIT` 记录。该探针
明确记录本地 writer lock 无法阻止锁外部写入在读与保存之间被覆盖，这是已知
的并发边界，测试本身通过。完整回归仍只使用合成账号、临时 HOME、固定源码
或官方源码检出及离线网络保护。

## 支持版本放行还需要什么

1. v0.1.6712 的源码引用已按上节建立映射，官方发布工作流也已核对。KeyPlans 路径已有合成处理器测试，但尚未在独立环境加载该发布版应用并验证插件运行，因此不能将此项提升为实际发布版兼容认证。Windows 发布检查没有执行签名验证，未知或自行修改的构建不能被顺手称为已经验证。
2. 正式设计区分“检测到版本/能力”“该版本已测试”“当前账号状态可准入”三层。严格 schema 拒绝未知字段只能发现一部分变化，不是未来行为兼容性保证。
3. 版本或模式变化后重新核对，不能沿用过期“配置已核对”；错误/不确定不重试可能已提交的操作，也不为了继续工作更改用户模型/隔离模式。
4. 在上述结果形成前，保留最低 release/支持矩阵待定。项目所有者允许补齐固定 Go 构建缓存，不等于允许安装或升级用户现有 Magpie。

当前相关门禁及实际结果见 [验收矩阵](acceptance-matrix.md)、[P0-E](p0-e-findings.md)、[设计提案](design.md#5-平台和兼容性)。
