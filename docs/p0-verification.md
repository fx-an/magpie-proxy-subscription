# P0 隔离验证

状态：**P0-A/B/C/D 探针已运行，整体 P0 的生产写入门禁尚未通过**。项目所有者在 2026-12-14 明确批准使用正式 Management API 的修订设计，并开始 P0 隔离验证。

**最新结论见 [P0-B 记录](p0-b-findings.md)**：公开 DTO 的模型选择来源存在实际不可逆反例；跨进程保守锁组件通过；真实 Magpie web 的 options→Bun→service 引导及重开连接已验证。尚未批准变更架构或安全承诺。

后续已选择保持原版、论证受限首版。[P0-C 记录](p0-c-findings.md) 验证了标准原生夹具的字段保留，也证明公开条件不能认证全部隐藏历史状态；Claude 有客户端环境同步与动态 egress 边界。真实双页面初始化仍能产生 token 竞争，尚非可发布插件。

2026-12-15 已确认允许原版整理旧内部记录、继续验证有效设置保留。[P0-D](p0-d-findings.md) 补上首次空 map 绑定、孤立代理保留、配置/健康分离与 web 显式重连证据。原生桌面与宿主所有权组合验证仍在门禁内。

本阶段只产生可丢弃探针与证据，不构成可用插件、最低版本声明或正式发布。未经新的集成结果，不把 Node 组件测试说成已通过 Magpie/Bun/浏览器的完整验证。

## 安全边界

- 不创建真实 Magpie 管理密钥，不修改主配置或账号代理，不读取真实账号凭据。
- 真实处理器验证只能使用临时 HOME 与合成供应商/账号/key。
- 内核为假的测试子进程，不下载或运行真实代理内核，不连接真实订阅。
- 不修改上游 Magpie 源码；拟用 Go overlay 注入临时测试文件。
- 下载、工具链和构建缓存放在忽略的工作区目录；测试使用独立临时 HOME/已核对所有权的临时目录。不提交机器路径、日志中的秘密或工具二进制。

## 探针与门禁

| 项目 | 要证明什么 | 不能据此声称什么 | 当前状态 |
| --- | --- | --- | --- |
| 管理 API | 合成账号识别、首次绑定、孤立代理保留、保存/读回与丢更新边界 | 通用安全写适配器；跨客户端 CAS；真实账号已配置 | 24 顶层 / 129 叶子，组合重复 3 次通过；含非无损与不可逆反例 |
| 控制通道 | token、Host/来源限制、窄路由、后台 key 隔离 | 全平台完整插件安全验收 | Node/Bun 各 14/14；纯 sandbox 8 项通过，另有真实页面引导 |
| 多实例与假内核 | single-flight、合作进程租约、自有 child 关闭 | 真实 host/CLI 排他性与崩溃自动恢复 | 独立 lease Node/Bun 各 9/9；未接入控制通道 |
| 实际宿主与页面 | Bun 进程树、CLI 端口、真实 options/bridge/service | 用户旧版本、native WebKit、并发首次初始化已解决或自动恢复 | 上游 14 顶层通过；web 引导/重开及旧页显式重连通过；双页面 token 竞争仍存在 |

## 环境基线

- 本机：macOS ARM64；Node v24.15.0。系统原有 Go 为 1.25.1，未发现 PATH 中有 Bun。
- 已在忽略的工作区缓存准备 Go 1.26.8 与 Bun 1.4.2，未升级系统 Go、安装的 Magpie 或用户插件环境。
- Bun GitHub release 直接下载超时；改取官方 npm registry 的 `@oven/bun-darwin-aarch64@1.4.2`，不执行安装脚本，校验 registry 提供的完整 SHA-512 integrity 后只提取预期可执行文件，并验证版本。开发工具取得成功不代表已实现 Mihomo 安装器。
- 最初本地 Magpie 归档被发现截断、缺失 `third_party`，导致第一轮构建失败；这不是上游构建缺陷。重新取得完整固定提交归档，验证 gzip 完整性、路径与成员类型后安全提取；4 个上游 fork 模块均保留，未偷换成普通依赖版本。
- 使用 [固定提交官方归档](https://codeload.github.com/yetone/magpie/tar.gz/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf)，本次归档 SHA-256：`26d762f18e75280640f3a8943781d26a889d15b58266030ca0be2794d39108a3`。原不完整只读调研目录不动，完整夹具位于工作区缓存。

## 实测：管理 API 的保存边界

探针见 [测试](../spikes/p0/admin-api/p0_proxy_binding_test.go) 与 [运行说明](../spikes/p0/admin-api/README.md)。通过 Go overlay 调用实际 GUI 管理处理器；独立 gateway 测试验证真实授权 guard，探针自身并不替代整条 HTTP 集成链。

1. 正式 `GET providers` 可列出 Codex/Claude 各两个合成登录账号及三个合成 KeyID（含关闭的 key），未回显测试中的完整秘密 canary。
2. 自定义 API-key 供应商的最小 `{id, accountProxies}` 请求返回 400，原因是缺少 base URL；原存储未改变。
3. **Codex/Claude 的同样最小请求返回 200，但清空原模型、fallback、unlisted 设置，并替换整个账号代理映射，导致兄弟账号代理丢失。** 这是危险行为复现，不是推荐写法。
4. 对三类夹具，显式保留编辑字段并合并整张代理 map，可做到持久字段比较中仅目标代理变化，且正式 `GET providers` 能读回完整预期代理 map。**这里的编辑表单由测试存储真值构造，不证明仅凭公开 GET DTO 就能无损重建生产请求。**
5. 编辑表单省略 map 时保留；显式 `{}` 清空。
6. 两个客户端读取同一旧状态，分别修改不同账号，再先后保存：两次均 200，第二次把第一次的变更还原。该反例不需要并行线程即可证明接口不提供所需 CAS 保证。插件内锁、重读和读回不能消除外部客户端的竞态，也不应自动“回滚”外部修改。

最终集成复跑：6 个顶层 / 11 个叶子用例通过，约 3.427 秒；此前 `-count=3` 重复运行亦通过。负向边界用例的 PASS 仅表示成功复现限制。

## 实测：控制通道与浏览器

- [组件探针](../spikes/p0/runtime/README.md)：Node v24.15.0 与 Bun 1.4.2 各 14/14 通过，覆盖秘密隔离、固定业务路由、Host、bearer、来源、体积限制、显式启动及关闭。
- 随机控制 token 与后台管理 key 分离；仅后台构造固定上游请求，页面不能带任意路径/请求体借用管理权限。
- opaque-origin 浏览器请求带自定义鉴权头时需要 CORS 预检；默认 strict 服务拒绝，不能因为 Node fetch 成功就声称浏览器能用。显式 opaque 模式只允许无副作用的固定预检，实际业务另验 token；`null` 不是身份。
- [浏览器夹具](../spikes/p0/browser-opaque.mjs) 在真实 Chromium 158 运行：8 项检查均为 true，包括父页面观察到消息来源为 `null`、默认停止、strict 被浏览器拒绝、错误 token 被拒绝、脱敏账号 DTO、假内核启动/停止以及普通来源被拒。
- 夹具第一轮因经典脚本误用顶层 await 失败，观察后改为 module 并复跑通过。最终浏览器任务空间已关闭，测试服务器已停止。
- **浏览器夹具不是 Magpie。** token 引导是人工合成输入，未验证真实 options 首次竞争、Magpie iframe 完整 CSP、服务导航、native WebKit 或远端 web 模式。当前结论仅是通道方案在真实 sandbox 浏览器中的组件可行性。

## 实测：宿主与生命周期

[选定上游测试脚本](../spikes/p0/run-upstream-checks.sh) 在固定源码与真实 Bun 1.4.2 下运行：plugin 4、gateway 2、gui 8 个顶层测试全部通过。

- Bun 宿主正常 stop、超时强杀及自行退出，均清理测试插件的后代进程树。
- 普通 CLI 服务端口被挪到自己的空闲端口，不等待 app 已占用的原端口；其他 options 保留。
- 页面读取权限、options 设置/读取与限制、页面隔离、宿主 warm 门禁、web guard、服务反代已通过**上游测试**，不是完整本插件的端到端验收。
- 管理 guard 验证无 key/错误权限/远程 local-key/浏览器头/DNS rebinding 被拒，授权后端调用通过；admin 与 Library 权限分开。
- P0-A 组件的 8 个并发 start 只生成一个假 child，关闭等待自有进程退出；P0-B 增加了独立保守租约实验，但没有接入真实 host/CLI，也没有 stale PID 自动恢复或期望状态恢复实现。

## 复现入口

先按上述固定提交与工具版本准备完整源码夹具、工作区 Go 缓存和 Bun；运行器不会安装插件或启动用户产品。默认夹具位置为忽略的 `.cache/upstream-d4ac6cbf`，可用 `P0_MAGPIE_SOURCE` 指向另一个完整只读夹具。

```sh
bash spikes/p0/admin-api/run.sh
bash spikes/p0/run-upstream-checks.sh
node --test spikes/p0/runtime/control.test.mjs
.tools/bun-1.4.2/bun test spikes/p0/runtime/control.test.mjs
node spikes/p0/browser-opaque.mjs
# 在浏览器打开打印的本地 URL，检查结果；随后停止服务（也会在三分钟后自动关闭）。
```

Go 测试 HOME、代理环境与 keychain/agent 工具由上游 testenv 隔离，公网请求由 Offline 拒绝；合成登录 fixture 再次使用临时 HOME。构建与模块下载发生在准备阶段，不等于测试访问真实供应商。

## 结果与后续

**当前不进入 P1–P3 业务功能，也不开放真实账号写入。** 已验证正式 API 的存在与部分能力，但最小补丁与跨客户端无损写入假设已被反例推翻，不能将“测试全绿”写成“安全关联已完成”。

P0-B/C/D 已补充公开 DTO 重建、受限条件、独立跨进程组件与真实 web 引导/竞争/显式重连证据。余下项目见 [当前未通过门禁](p0-d-findings.md#6-仍需验证的门禁)，不把下列工作理解成可以绕过门禁继续写产品：

1. 从公开 GET DTO 而非内部存储构造版本限定的编辑请求，系统验证字段缺失、默认值、复杂供应商及不可重建状态；不能从少量 fixture 外推所有账号安全。
2. 明确对外部并发编辑能提供的保证；必要时评估更窄的正式原子更新接口，若要改变产品承诺则先确认。现阶段不改上游、不发 PR，也不假定上游会接受扩展。
3. 实测真实 Magpie 的控制 token 引导、多页面首次初始化、options 导致的共享宿主重启与连接恢复。
4. 实测跨进程互斥、CLI 先启动、崩溃后所有权及假内核恢复；当前 single-flight 只在一个对象内。
5. 上述门禁收敛后再形成正式产品实施计划。任何时候都不暗中改文件或退回手动关联。
