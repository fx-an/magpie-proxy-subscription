# 源码核查记录

核查日期：2026-12-14。以下是**只读源码结论**，未运行产品插件、真实代理节点或跨平台验收。不要把它们当成已实现功能。

## Magpie

固定参考提交：[`d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`](https://github.com/yetone/magpie/commit/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf)。

| 事实 | 证据 |
| --- | --- |
| 页面可以声明本地服务，也可向供应商/agent 菜单添加入口 | [page.go](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/page.go#L15-L106) |
| 页面 bridge 公开的读取权限是用量与供应商列表，不是通用配置写权限 | [page.go:98–100](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/page.go#L98-L100) |
| 本地服务被代理到 web 模式页面，但页面保持 sandbox 隔离，不能借用主窗口 cookie/API | [pageservice.go:17–40](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/pageservice.go#L17-L40) |
| 插件宿主惰性加载；打开有宿主模块的页面可 Warm。没有 Bun 时 Warm 不保证启动 | [host.go:1028–1042](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/host.go#L1028-L1042) |
| 关闭宿主会清理其进程树，不能把普通内核子进程当作独立 daemon | [host.go:1060–1102](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/host.go#L1060-L1102) |
| app/web/serve 等与普通 CLI 对页面服务的处理不同，改服务端口不等于禁止模块初始化 | [host.go:1504–1534](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/host.go#L1504-L1534) |
| 账号独立代理优先于供应商代理；未配置时继承 | [proxy.go:59–106](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/provider/proxy.go#L59-L106) |
| Magpie 自带账号代理选择器，适合复用现有 UI 完成一次关联 | [app.js:8380–8387](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/assets/app.js#L8380-L8387) 与 [8448–8482](https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/assets/app.js#L8448-L8482) |

没有确认到支持第三方插件安全写账号代理的稳定 SDK。GUI 的内部保存端点存在，但其存在本身不构成插件可调用或兼容承诺。

## Cockpit Tools

参考本地干净源码快照 `cockpit-tools@910f22f8d51b01bfddab2d93808323745c7ff505`，清单版本 1.6.0。此处记录文件位置用于核查，不复制实现。其清单许可为 `CC-BY-NC-SA-4.0`。

```text
来源/目录：src-tauri/src/modules/codex_proxy_catalog.rs:1-73,1472-1565
节点/分组：src-tauri/src/modules/codex_proxy_subscription_parser.rs:24-61,180-205
绑定快照：src-tauri/src/modules/codex_proxy_catalog_binding.rs:21-52
原生配置：src-tauri/src/modules/codex_proxy_native_profile.rs:64-155,218-309
内核安装：src-tauri/src/modules/codex_proxy_engine_install.rs:1-175,577-646
平台资产：sidecars/mihomo/upstream-assets.json:1-38
进程管理：src-tauri/src/modules/codex_proxy_engine.rs:1-87,454-515
Windows：src-tauri/src/modules/codex_proxy_engine_process.rs:11-89
稳定入口：src-tauri/src/modules/codex_proxy_desktop_router.rs:1-20,46-68,120-140
检测：src-tauri/src/modules/codex_proxy_probe.rs:1-43,220-277
```

核查到的关键行为：

- 当前源码的托管 Mihomo 版本为 1.19.33，旧设计文档的 1.19.31 已过时。下载/导入显式触发，验证归档、大小、哈希与版本后原子发布。
- 绑定包含节点/依赖快照或不可变原生 profile 引用；刷新目录不自动替换账号出口快照。刷新失败保留最后成功目录，并记录错误；版本不一致的旧结果不得覆盖新状态。
- 名称参与节点身份，改名和重名情境仍可能改变 ID，不能宣称“刷新永远保留所有节点身份”。
- 对消费者提供稳定回环入口，内部内核端口和认证可随机；旧连接可继续持有旧实例租约。解绑后的入口拒绝新连接，不静默直连。
- 完整原生 profile 允许保留用户路由规则，其中可能有 DIRECT。不能把完整配置模式与严格固定节点模式混同。
- 延迟测速与出口 IP 检测是隔离操作，不修改活动账号，也不证明所有实际 AI 请求都经过了该出口。
- 未核验到完整的“卸载应用自动删除所有持久引擎、秘密和引用”的承诺；临时目录清理不等于卸载清理。
- 自动刷新开关的旧文档与当前实现存在差异，插件将自行明确并测试刷新语义，而不是照搬文档措辞。

## 使用这些结论的限制

后续实现前仍需验证 Magpie 的实际插件加载、页面认证通道、单实例和进程树行为。未经验证，不声明最低版本、跨平台支持、无中断恢复或自动账号绑定。
