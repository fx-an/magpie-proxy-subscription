# 全类型账号关联：产品目标与现有原版能力

**P0-G 合成账号验证，2026-12-15**。固定源码 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`。覆盖六组配置和五组切换场景。结果只适用于表中条件，尚无发布版兼容性或生产写入结论。

## 用户预期

所有者确认预期不超过5条出口、每出口独立实例；询问首版账号范围时回答“应该所有类型都可以把”。目标应是类型无关的真实账号关联，不是 Codex 专用页面。这个预期没有撤销模型/限额/其他账号代理保留、原版 Magpie、无直接配置编辑或真实环境操作的边界。

需要区分：**原版已有跨类型的代理选择机制**，与**插件现已具备可保真的跨类型写入口**。前者不能替代后者；也不能用“全类型能展示”冒充已经完成全类型关联。

## 已核对的代理消费与身份

- [原生登录账号](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/provider/proxy.go#L66-L82)：Provider.Account 非空时，按完整 User 的 lower+trim 从 AccountProxies 取值，再回退供应商代理。不截断 workspace/组织后缀。
- [API-key 供应商](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/provider/proxy.go#L66-L71)：按选中 key 的 KeyID 查 AccountProxies；插件应使用公开提供的稳定 KeyID，不读取真实 key 来自行推算。其 [保存清理规则](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/provider/proxy.go#L175-L187) 只保留当前 KeyList 的条目，不能将原生孤立 User 键的保留证据直接推广到此类。
- [插件账号](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/provider/plugins.go#L1145-L1155)：宿主将内部账号 handle 映射回已保存登录的 User，再调用 ProxyOfLogin。这证明存在正式代理消费路径，不证明任意第三方插件的自定义网络代码都遵守它，亦不提供跨插件配置写权限。
- [模型级代理优先级](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/provider/modelproxy.go#L3-L27)：模型自己的代理可覆盖供应商、账号和 key，可显式 DIRECT/global。因此账号 map 读回不等于该账号每个模型流量都已走新出口；不能为了强行路由而悄悄删除原有模型代理。

这支持在领域层建统一账号引用，再按身份来源适配，而不是在页面里把“账号”等同于两个原生订阅名称。它没有消除保存问题。

## 正式入口核对

在本版本的 [管理接口白名单](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/admin.go#L39-L83)、[供应商命令](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/cli/providers_cli.go#L633)、[页面 SDK](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/pagebridge.js#L204-L235) 中，未找到只改一个已有账号代理的操作。[登录切换和 Key 选择](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/providers.go#L4326-L4506)改变当前账号。绑定仍走 `GET /providers` 和 `POST /provider/save`，由保存表单提交整张账号代理表。上述路径均相对于 Management API 前缀。

## 合成账号支持矩阵

| 配置 | 首次绑定、改绑、解绑 | 原版选中账号 A → B → A | 证据边界 |
| --- | --- | --- | --- |
| Codex，两个登录 | 均通过 | 往返通过 | 保留已有账号模型、限额和其他设置。没有重启应用或验证已打开的会话 |
| 普通 Claude，两个登录 | 均通过，同时改写托管环境 | A → B 成功，切回 A 返回 400，仍选中 B | macOS 禁用钥匙串，只有 B 有独立账号目录。客户端环境随当前账号变化 |
| 已隔离 Claude，两条独立 Magpie 登录 | 两条映射可分别绑定并恢复原代理 | Magpie `/login/switch` 被拒绝；账号排序可改变网关首选登录 | `isolated=true`；五个合成 Claude Code 文件保持原样。没有启动 CLI 或发送模型请求 |
| Gemini，两个已保存登录 | 均通过 | 往返通过 | 验证 Magpie 选择顺序和代理，不涉及 Google 在线登录或 CLI 会话 |
| Copilot，GitHub 与多个 GHE 主机 | 合成账号绑定和旧 GHE 名称迁移通过；过期预览与畸形主机身份拒绝 | 主机限定账号分别解析到各自代理 | 验证旧代理随稳定登录 ID 改名迁移；不访问 GitHub 或启动 Copilot |
| 自定义供应商，两个启用 Key、一个停用 Key | 两个启用 Key 均通过 | 往返通过 | 停用 Key 保留。显式选择的模型保留 `direct`，无覆盖的模型才跟随 Key |
| 合成插件，OAuth 和 API 各一个 | 两个登录均通过 | 往返通过 | 原版 `plugin.ProxyFor` 按两个内部标识查到各自代理。仅用原版测试缓存装入声明，未运行第三方插件 |

### 如何判定

- [可复跑探针](../spikes/p0/admin-api/p0_proxy_cycle_test.go) 在临时 HOME 内调用真实管理处理器。五组双账号依次绑定 A、绑定 B、改绑 A、改绑 B、解绑 A、解绑 B。单账号组只执行自己的三步。`PublicEdits` 每轮共 33 次保存。该组的起始映射均为空，解绑恢复原先的继承状态。
- 每次保存只从公开响应构造表单。对照独立预期，逐项比对整个持久化 Provider 和去掉只读 `egress` 的公开快照。再检查两个身份的原版代理解析，最后一个解绑时显式提交 `{}`，确认读回再次省略空表。每组都预置了 `maxRPM=37`、回退设置和供应商默认代理。
- 切换使用另一批预置了不同代理的夹具。只提交 `POST /login/switch` 或 `POST /keys/use`，不随切换重写代理。核对公开活动身份、公开和持久化两份映射、当前 Provider 的 `ProxyChoice()` 和两个账号各自的解析结果。成功仅说明配置选择符合预期，没有发送 AI 请求或测量出口 IP。

### 解绑时恢复原代理

`Restore` 在六组配置中分别给首个账号预设独立 HTTP 代理。双账号组还给另一个账号预设了不同的代理。先从公开响应记下原值，绑定出口再改绑，最后恢复到首次绑定前的值。六组都只提交一次恢复请求，持久化设置、公开快照（排除 `egress`）和账号代理选择均符合预期。

| 场景 | 恢复请求次数 | 观察结果 |
| --- | --- | --- |
| 六组配置中目标被外部改写，仍使用旧预览 | 0 | 写前重读有差异，保留外部值 |
| 六组配置刷新预览后，目标已不等于插件最后写入值 | 0 | 即使两次读取一致，也拒绝恢复 |
| Codex 预览后另一个账号被改写 | 0 | 两个账号都保留现值 |
| Codex 原先继承供应商代理 | 1 | 移除最后一条覆盖，公开响应再次省略空表 |
| Codex 模拟响应丢失或无法读回 | 1 | 标记未知，测试端独立检查确认写入已发生 |
| Codex 保存后另有写入，或提交无效请求被拒 | 1 | 标记未知，分别保留外部值或原有绑定，不重试、不回滚 |

原值只保存在测试内存中。尚未验证重启后找回原值、带认证的旧代理、出口删除或卸载。前后值相同也无法证明期间没有其他人改动。外部请求若落在最后一次重读与保存之间，仍可能被覆盖，见 [P0-C](p0-c-findings.md)。

### 两处会影响产品提示的差异

1. 普通 Claude 还有账号代理时，原版会把当前 CLI 账号的 HTTP 代理写到由 Magpie 管理的客户端环境中。**解绑最后一条后，网关继承供应商代理，Claude Code 的托管 HTTP、HTTPS、NO_PROXY 和归属记录则被移除**。不能据此推断客户端最终直连或继承供应商代理。见[原版同步条件](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/provider/claude_proxy_env.go#L91-L119)。切换失败时应重新读取当前账号，不能把请求目标显示为已切换。
2. 合成插件里的 API 身份走登录路径。原版从[本地插件账号元数据](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/providers.go#L1442-L1465)重建身份，由[登录命名规则](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/provider/plugin_accounts.go#L68-L104)生成 User。当前样例使用唯一 `accountId`。缺少稳定标识、重名、改名和迁移仍需单独判断，不能依据界面上的 Key 字样套用独立供应商的 KeyID。

### 范围限制

尚未覆盖全部内置订阅、预设供应商、迁移记录、任意模型历史或实际第三方插件。P0-G 对照已知夹具验证序列，没有扩大 P0-D/E 的写前准入规则。不能从通过的样例直接生成正式支持名单。

已存在的 [P0-B 反例](p0-b-findings.md) 和 [Claude 边界](p0-e-findings.md#6-已有-claude-隔离模式可核对的窄状态而不是防并发同步保证) 仍有效。即使实际代理选择跨类型，也不能立刻宣称通用 GET→save 保留全部模型来源、具有 CAS 或不会同步客户端环境。

## 首版账号范围建议

目标仍是覆盖所有类型。以下顺序用于下一轮隔离验收，尚未批准限制首版账号范围。当前没有可向真实账号开放的写入名单。

| 账号状态 | 下一步 | 放行前需要补齐的证据 |
| --- | --- | --- |
| Codex 原生登录 | 保持现有独立候选与历史证据 | 发布版本兼容性、隐藏配置与全量公开 DTO 可逆性仍未闭环 |
| Gemini 原生登录 | 固定源码离线探针已通过：唯一有效登录可保留旧代理绑定；重复身份、含失效登录的账号范围、显式模型选择均拒绝且零保存 | 只验证了本地合成账号和固定源码。仍需发布版本兼容性、完整 DTO 可逆性和真实产品认证流程证据；不构成正式写入支持名单 |
| Copilot 原生登录 | 固定源码探针覆盖 GitHub/GHE 主机身份隔离、旧 GHE 名称与代理迁移、同名 GitHub 映射保留，以及过期预览和畸形主机身份拒绝 | 只验证本地合成登录和固定源码。仍需发布版本兼容性、真实产品认证流程和产品环境验证；没有访问 GitHub、启动 Copilot 或验证真实流量 |
| ChatGPT API 原生登录 | 固定源码合成探针核验同邮箱不同注册身份的公开名称、代理映射隔离、旧预览拒绝及公开 DTO 不泄露注册 clientId | 仅固定源码与合成注册。仍需发布版兼容性、产品认证流程和实际流量证据，不构成正式写入支持名单 |
| 独立 Key 供应商 | 固定源码离线探针已覆盖自定义供应商、OpenRouter 预设、停用、删除、轮换和换序；以公开 KeyID 定位，保留其他代理，过期预览拒绝 | 仅本地合成 Key 和固定源码。仍需发布版兼容性、完整 DTO 可逆性及真实产品认证流程证据；不构成正式写入支持名单 |
| 插件 OAuth 和 API 登录 | 固定源码合成探针覆盖唯一登录身份、重复/缺失身份、槽位折叠、账号标识变化及代理解析 | 公共 `User` 不显示其来自 `accountId`、`metadata.email` 还是 `email`，无法证明回退字段长期稳定。第三方插件是否使用宿主代理仍需单独验收 |
| 已隔离 Claude | 固定源码合成探针已覆盖两条独立有效登录各自绑定与恢复、网关首选顺序变化、Magpie `/login/switch` 拒绝，以及 Claude Code 文件保持 | 仍需发布版本兼容性、真实认证流程和产品环境验证。没有启用或关闭隔离模式，也没有验证真实 Claude Code 进程 |
| 普通 Claude | 固定源码复核通过：切换到 B 后切回 CLI-only A 返回 400，B 仍为活动账号且两条代理不变；解绑最后一条映射后网关继承供应商代理 | 在临时 HOME、macOS 禁用钥匙串条件下验证。客户端托管的 HTTP、HTTPS、NO_PROXY 变量和归属记录会被移除；没有启动 CLI 或发送模型请求 |

### 2026-12-18 · 独立 Key 供应商补测

固定 Magpie 源码 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf` 的隔离探针通过真实管理处理器和正式公开 GET。候选只读取 KeyList 中的 KeyID，不读取或返回 API Key。夹具包含自定义供应商与 OpenRouter 预设，各有两个启用 Key 和一个停用 Key。

- 目标 KeyID 代理变更后，保留其旧代理、兄弟 Key 代理、供应商代理和已保存 Provider 配置。停用 Key 仍是独立身份，启用后其代理及兄弟代理不变。
- 重复公共 KeyID、显式模型选择均在保存前拒绝。相同 Key 集合换序后，旧预览冲突，新预览可继续。
- 删除 Key 只清除该 KeyID 的代理，其余代理保留。旧 KeyID 预览冲突，剩余 Key 的新预览仍可绑定。
- 更换 Key 将旧代理映射迁移至新 KeyID，旧预览冲突，刷新后按新 KeyID 才可继续。
- Key 专项 **1 个顶层 / 8 个叶用例**通过。完整管理接口三轮回归及纳入 P0-H 写锁的联合三轮回归结果以 [项目进度](../PROGRESS.md) 中相同标题的记录为准。

这只证明合成密钥在固定源码中的配置行为。没有访问供应商、发送 AI 请求、验证代理健康或真实流量，也没有形成正式支持名单。原版保存会清理当前 KeyList 不再存在的代理映射；身份仍可能因上游 Key 管理而变化。本轮随后继续了下面记录的插件 OAuth 与 API 登录身份审计。

### 2026-12-18 · 插件 OAuth 与 API 登录身份核验

固定 Magpie 源码 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf` 的 test-only overlay 经真实管理处理器和公开 GET 验证合成插件登录。

- OAuth 与 API 登录使用各自的公开 `User` 映射，`plugin.ProxyFor` 对两个合成内部账号句柄分别解析到对应代理。账号代理表和其余 Provider 字段保持不变。
- 重复底层 `accountId` 会由账号槽位生成后缀，候选拒绝该派生身份。缺失标识时 OAuth 的 “Signed in” 与 API key 末四位提示均被拒绝。移除一个重复槽位后，旧映射不会转移到留下的基础身份。
- 账号标识改名时，旧预览冲突；刷新后的公开身份仍会因旧映射成为孤儿而被拒绝。metadata email 变更有同样保护。
- **公开 DTO 不说明 `User` 来自 `accountId`、`metadata.email` 还是 `email`。** 探针证明把同一邮箱从 `accountId` 移到 `metadata.email` 后，完整公开 DTO 不变。唯一 metadata email 在当前快照可通过候选检查，但其长期稳定性无法仅凭公开 DTO 证明。
- Plugin 专项 **1 个顶层 / 8 个叶用例**通过。管理接口全套 **34 个顶层 / 180 个叶用例**连续三轮通过，0 跳过。此前加入 P0-H 的联合回归 **36 / 190** 也连续三轮通过，日志为 `runtime/p0-h-plugin-combined-repeat.log`。本轮最新联合回归 **37 / 191** 与隔离 Claude 双登录结果见下节。
- 测试使用合成认证数据、测试缓存中的插件声明、临时 HOME 和离线网络保护；未执行第三方插件、未访问认证服务、未发送 AI 请求或验证真实流量。不能据此形成生产写入许可或插件支持名单。

### 2026-12-18 · 已隔离 Claude 双登录核验

固定源码的 test-only overlay 以两条独立、非 lapsed 的 Magpie 登录 B/C 和仍归属 CLI 账号 A 的合成 Claude Code 文件，验证 `isolated=true` 下的账号绑定与网关首选登录。

- B、C 各自绑定代理后，`provider.ProxyOfLogin` 分别返回自己的代理。再把账号顺序改为 C→B 和 B→C，`provider.FirstLogin` 跟随顺序变化，两个代理映射保持不变。
- 正式 `POST /login/switch` 对隔离状态返回 HTTP 400，网关首选账号、Provider 全量状态和五个合成 Claude Code 文件均未变化。恢复 B/C 原代理后再次核对完整 Provider。
- 同一探针还保留 A+B（其中 CLI-held A 在隔离模式公开为 lapsed）整组零保存拒绝，以及设置文件缺失、无效 JSON 和非 true 模式值的拒绝边界。
- 隔离 Claude 定向回归 **4 个顶层探针 / 9 个叶用例**连续三轮通过；完整管理接口 **35 / 181**，加入 P0-H 后 **37 / 191**，均连续三轮通过且无跳过。日志见[管理接口探针记录](../spikes/p0/admin-api/README.md#two-independent-magpie-logins-while-claude-remains-isolated)及[P0-H 记录](../spikes/p0/write-lock/README.md)。
- 仅使用固定 Magpie 源码、合成认证、临时 HOME 和离线保护。没有启动 Claude Code、登录供应商、发送模型请求或验证真实流量，也没有切换隔离模式。证据限于网关配置与首选账号的合成状态，不能作为产品写入许可或正式支持名单。

### 2026-12-18 · 普通 Claude 切换失败与最后解绑复核

在固定 Magpie 源码和临时 HOME 中定向重复 `CycleSwitch/claude` 与 `CyclePublicEdits/claude`。

- 登录 B 的切换成功。返回只有 CLI 凭据的登录 A 时，macOS 禁用钥匙串条件下正式处理器返回 HTTP 400 `MAGPIE_NO_KEYCHAIN`。随后公开 GET 仍显示 B 活动，持久化和公开账号代理表保持原值，两条登录仍各自解析到原代理。
- 逐个解绑后，其他账号仍保留各自映射。解绑最后一条后，`ProxyOfLogin` 对两条账号均回退到供应商代理。Claude Code 客户端环境中的托管 `HTTP_PROXY`、`HTTPS_PROXY`、`NO_PROXY` 变量以及归属记录均被移除，同时保留无关环境设置。
- 两个定向顶层用例各有一个 Claude 子用例，连续三轮通过，0 跳过，包内 5.136 秒。日志为 `runtime/p0-admin-api-ordinary-claude-boundaries-repeat.log`。
- 测试只使用合成凭据、临时客户端文件和本地离线保护。未使用真实账号、真实钥匙串或 Claude Code 进程，未发送模型请求，也未验证真实流量。

### 2026-12-18 · 固定源码账号与 Key 计划盘点

盘点使用固定上游归档 `.cache/downloads/magpie-d4ac6cbf-complete.tar.gz`，对应源码提交 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`。归档 SHA-256 为 `26d762f18e75280640f3a8943781d26a889d15b58266030ca0be2794d39108a3`。

- `provider.accountIDs` 声明 19 个可列出的内置订阅标识。这是静态订阅 ID 清单，不代表当前用户有 19 个已登录账号。
- `provider.retiredBuiltins` 将其中 14 个标为由插件承接：`antigravity`、`commandcode-plan`、`cursor`、`devin`、`factory`、`grok`、`kiro`、`mimo-app`、`qoder`、`qoder-cn`、`workbuddy`、`workbuddy-ai`、`zcode` 和 `zed`。其余五个是 `claude`、`codex`、`copilot`、`chatgpt-api` 和 `gemini`。运行时是否由插件承接还会结合 mover 与 migration 状态判断。
- `Accounts()` 从 Claude、Codex、Copilot、ChatGPT API、Gemini 和 Antigravity 的登录来源收集原生账号，再过滤插件承接的内置 ID，并合并插件账号。因此静态订阅 ID 列表、实际登录账号和当前可见 Provider 是不同范围。
- 源码定义的迁移状态为 `moving`、`plugin`、`back`、`failed` 和 `removed`。它们描述单个内置类型的迁移记录状态；本次只检查固定源码定义，没有读取真实用户的迁移文件。
- `PresetDef.KeyPlans` 标记了十个支持按 Key 选择计划或区域的预设：`zhipu`、`zai`、`stepfun`、`stepfun-cn`、`xiaomi`、`baidu-qianfan`、`tencent-cloud`、`huaweicloud`、`volcengine` 和 `siliconflow`。代理保存、计划元数据保留、计划变化后的旧预览冲突、端点选择和 Key 轮换均有逐项合成探针；仍未覆盖真实供应商接口或模型请求。
- 现有合成原生账号探针覆盖 Codex、Claude、Gemini、Copilot 和 ChatGPT API。十个 Key 计划预设也已有固定版本及一个公开上游快照的专项探针。未经专项探针，不扩大候选范围。

共同条件是固定版本可核验，保存前能展示差异，原值与最近一次写入记录可跨重启核对。遇到未知结果，只允许重新读取并展示差异。已确认插件内使用跨进程写锁，[P0-H](../spikes/p0/write-lock/README.md) 已覆盖合成 Codex 账号。原版整表保存仍存在外部并发覆盖窗口。若要求绝不覆盖同时发生的外部编辑，当前写入路径无法满足。其余产品条件见[验收矩阵](acceptance-matrix.md)。

### 2026-12-18 · Copilot 主机身份与旧映射迁移核验

针对固定源码 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`，新增只在测试 overlay 中启用的 Copilot 候选。GitHub 用户 `mona`、`mona@a.ghe.com` 与 `mona@b.ghe.com` 保持不同代理映射。旧 GHE 登录仍保留稳定登录 ID，首次列出时将账号代理从未限定主机的旧名迁到完整 GHE 名称。若 GitHub 登录也使用 `mona`，旧代理留在 GitHub 身份，GHE 不继承它。账号移除后的旧预览和畸形主机名均在保存前拒绝。

- Copilot 定向探针 **5 个顶层 / 5 个叶用例**连续三轮通过，0 跳过，包内 5.455 秒。
- 完整 admin-api 选择 **40 / 186**，加入 P0-H 后为 **42 / 196**，均同进程连续三轮通过，0 跳过。包内运行时间分别为 161.053 秒和 173.957 秒。
- 日志位于忽略目录 `runtime/p0-admin-api-copilot-focused-repeat.log`、`runtime/p0-admin-api-copilot-full-repeat.log` 和 `runtime/p0-h-copilot-combined-repeat.log`。
- 固定源码、合成 token、临时 HOME 和离线网络保护用于探针。没有登录 GitHub、运行 Copilot、发送 AI 请求或验证真实代理流量。这些结果不形成正式写入许可或支持名单。

六平台工作流仅监听 `plugin/**`、`test/**` 和工作流定义。本轮只改 `spikes/` 与文档，推送不会触发该工作流，因此不沿用旧提交的 CI 结果。十个 `KeyPlans` 预设的计划变化后的旧预览冲突和各自端点选择已按固定源码与合成数据边界核验。

### 2026-12-18 · ChatGPT API 多注册身份核验

针对固定源码 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`，在 test overlay 中新增 ChatGPT API 候选。离线合成数据让两个注册共用邮箱与 subject，但拥有不同 `clientId`，正式公开 GET 将它们列为不同的登录名，其中第二个名称带有序号后缀。探针读取临时登录存储，仅在测试中核对公开登录名与各注册的对应关系，并断言正式 DTO 不泄露 `clientId`。

- 通过真实管理处理器更改其中一个登录名的代理后，该登录和兄弟登录仍各自解析到正确代理。目标登录凭据、注册记录、兄弟代理及规范孤儿映射均保留。
- 移除一个合成注册后，针对已移除登录名的旧预览返回冲突，零次保存。
- 公开身份重复、失效登录和显式模型选择均在保存前拒绝，零次保存。
- ChatGPT API 定向探针 **3 个顶层 / 5 个叶用例**连续三轮通过，0 跳过，包内总运行 3.194 秒。包含 P0-H 写锁的管理接口联合回归 **45 / 201** 连续三轮通过，0 跳过，包内总运行 182.172 秒。日志为 `runtime/p0-admin-api-chatgpt-focused-repeat.log` 和 `runtime/p0-h-chatgpt-combined-repeat.log`。
- 测试使用合成认证、临时 HOME、固定源码和离线网络保护。没有登录 ChatGPT、访问 OpenAI、发送模型请求或验证真实代理流量。结果仅说明固定源码与合成登录状态下的管理配置行为，不构成正式支持名单或真实账号写入许可。

推送路径不触发六平台工作流，本版不沿用前一提交的 CI 结果。之后已逐项核验十个 `KeyPlans` 预设。

### 2026-12-18 · 十个 KeyPlans 预设代理保存核验

固定源码中标记 `KeyPlans` 的十个预设均通过合成管理探针。每个预设使用两个合成 Key，主 Key 绑定第一计划区域，第二 Key 绑定下一计划区域。公开 DTO 只提供五字节 KeyID 指纹，测试以这些指纹作为代理映射身份。

- 对第二 KeyID 改绑代理后，主 `Provider.KeyPlan`、第二 Key 的 `KeyAccount.Plan`、两个 KeyID 和兄弟代理均保留，只有目标代理改变。
- 固定源码观察到的计划对为 `zhipu api/coding`、`zai api/coding`、`stepfun plan/api`、`stepfun-cn plan/api`、`xiaomi plan-cn/plan-sgp`、`baidu-qianfan personal/team`、`tencent-cloud plan/cn`、`huaweicloud plan/api`、`volcengine coding/agent`、`siliconflow cn/intl`。
- 定向探针 **2 个顶层 / 20 个叶用例**连续三轮通过，0 跳过，包内总运行 24.680 秒。含 P0-H 的联合回归 **47 / 221** 连续三轮通过，0 跳过，包内总运行 198.530 秒。日志为 `runtime/p0-admin-api-key-plans-focused-repeat.log` 和 `runtime/p0-h-key-plans-combined-repeat.log`。
- 该探针只证明已有 Provider 中保存代理时计划元数据不会被当前处理器清除。公开 DTO 没有完整的每 Key 计划编辑字段，因此不能据此证明从 DTO 新建或重建计划型 Provider 是安全的。测试使用合成 Key、临时 HOME、固定源码和离线网络保护，未访问任何供应商或发送模型请求。

计划变化后的旧预览冲突和计划区域端点选择均已核验。把某个 Key 切到 Provider 当前主计划时，原版把该 Key 的 `Plan` 规范化为空，表示跟随 Provider 主计划。后续只保留真实供应商行为和跨版本差异的核对。

### 2026-12-18 · KeyPlans 上游版本兼容复核

把固定测试版本 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf` 与公开上游提交 [`2cf5f35ef09add4d86eb5d5bdf613897b12688be`](https://github.com/yetone/magpie/commit/2cf5f35ef09add4d86eb5d5bdf613897b12688be) 对照。该提交时间为 2026-12-17 18:55 UTC。十个 KeyPlans 预设的计划 ID 与端点选择没有变化。Volcengine Agent Plan 增加 `deepseek-v4.1-flash-1214` 模型及对应模型事实，其余九个预设没有计划配置变化。

- 新版 Provider 增加 `Edited` 用户编辑时间戳。目标代理变化后时间戳随用户修改前进，这是预期的上游同步元数据变化。兼容探针单独核对该变化，并对除 `edited` 外的全部持久化字段继续逐字段比较。
- 新版 Provider 增加 `AccountAdded`，用于记录仅属于某账号或 Key 的额外模型。代理保存处理器会从已存 Provider 保留此字段。探针给第二个合成 Key 注入独有模型，保存代理后确认该模型仍只由对应 Key 提供。
- 固定版本和上游提交上的十预设定向探针分别连续三轮通过，各 **2 个顶层 / 20 个叶用例**，0 跳过。含 P0-H 写锁的固定版本管理接口联合回归 **47 / 221** 连续三轮通过，0 跳过。日志见 admin-api README 与本机忽略目录 `runtime/`。
- 上游 `ReplaceKey` 将 `AccountAdded` 按 KeyID 迁移。新增正式 `/keys/replace` 运行时探针后，固定版本和上游快照均验证了十个预设的轮换、计划与代理映射行为。固定版本早于 `AccountAdded` 字段，仅新版上游能验证该新增模型归属迁移。所有数据仍为合成值，未接触供应商、真实账号或实际代理流量。

这次兼容核对不改变产品支持范围，也不证明公开 DTO 能无损重建含每 Key 模型覆盖的 Provider。轮换和代理映射的合成运行时核验见下节。

### 2026-12-18 · KeyPlans 轮换跨版本核验

通过正式 `/keys/replace` 处理器，给每个 KeyPlans 预设的第二个合成 Key 换值。固定源码 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf` 和上游快照 `2cf5f35ef09add4d86eb5d5bdf613897b12688be` 均保留了第二 Key 的计划、主 Key 计划和兄弟 Key 代理，只把目标代理从旧 KeyID 移到新 KeyID。

- 新版上游另外将第二 Key 的合成 `AccountAdded` 模型随 KeyID 移至新 Key，旧 KeyID 与主 Key 均不再提供该模型，并在持久化 JSON 中核对了映射。
- 固定源码与上游快照的 KeyPlans 定向回归分别为 **3 个顶层探针 / 30 个叶用例**，各连续三轮通过、0 跳过。含 P0-H 的固定源码联合回归为 **48 / 231**，连续三轮通过、0 跳过。
- 日志保存在忽略目录 `runtime/p0-admin-api-key-plans-rotation-fixed-d4ac6cb-repeat-current.log`、`runtime/p0-admin-api-key-plans-rotation-upstream-2cf5f35-repeat-current.log` 和 `runtime/p0-h-key-plans-rotation-regression-current.log`。

此探针只验证固定源码和公开上游快照中的合成 Key 与配置迁移，不访问供应商、真实账号或代理流量，不形成正式支持名单或发布版兼容结论。
