# 宿主生命周期适配

当前开发版已增加 v2 系统文件锁恢复，详见[自动恢复与订阅变化](runtime-recovery-and-subscription-changes.md)。下文保留早期目录租约的设计及当时验收记录，不能据此判断新版会拒绝所有异常恢复。

本轮承接已确认的独立实例与保守租约方案，先完成固定 Magpie 源码的加载、明确关闭、宿主替换和异常退出验证，再推进代理转发。测试使用隔离配置，不操作日常 Magpie 或真实账号。

## 实现选择

固定源码 `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf` 的 `internal/plugin/host.js` 会调用模块导出的所有函数。插件改用原版已支持的默认 `{ server }` 对象，使后台辅助函数保持可导入，同时不被宿主当作初始化函数执行。入口继续只返回空钩子，不创建配置、读取凭据或启动内核。

原版在 stdin 关闭且没有未完成 RPC 时调用 `process.exit(0)`，没有可等待的插件关闭钩子。退出回调只能做同步工作，因此分为两条路径：

- 受信后台明确关闭：等待运行器停止自有进程、清理临时配置与稳定监听，最后释放租约，再移除退出监听。
- 宿主退出：退出监听同步中断运行器，取消配置检查并向自己持有的活动子进程句柄发送 SIGKILL；保留租约和未确认完成清理的目录。终止请求不等于已经观察到进程退出，新实例必须拒绝接管。

不改写 `process.exit`，不读取或接管宿主 stdin，不增加共享进程的信号处理器，不增加伴随服务。SIGKILL 无法执行 JavaScript 清理，固定 Magpie 的子树回收必须通过实际集成测试独立观察，不能用退出监听的单元测试代替。

## 接口与验证

`coreBackend()` 增加后台专用的 `attachHostRuntime(runtime)`。调用方先显式创建运行器，再附加宿主退出监听，后续经返回句柄执行 `start`、`stop`、`switchSnapshot`、`status` 和 `close`。切换调用沿用运行器的预检、提交与失败恢复语义。导入接口本身不附加监听。受信后台负责稳定配置映射、控制鉴权和关闭其他资源，页面不能提供这些依赖。

```js
const { openExitRuntime, attachHostRuntime } = await coreBackend();
const session = attachHostRuntime(openExitRuntime({
  directory: trustedRuntimeDirectory,
  store,
  registry,
}));
try {
  await session.start(exitId, generation); // 仅在明确的后台启动请求中调用
} finally {
  await session.close(); // 关闭后台时等待完成，再关闭 store 和 registry
}
```

新增 `runtime.interrupt()` 为终止性的同步中断，不释放租约，不声称完成异步清理，也不允许恢复启用。正常 `close()` 期间收到中断，同样不得在稍后的 Promise 完成时释放租约。

验证依次覆盖明确关闭与退出监听、启动中及关闭中的中断、仅终止自有句柄，以及实际 stock 加载、options replacement、EndHosts 和宿主强制退出。宿主生命周期本身不发送目标连接请求。稳定入口现已单独通过本机合成转发及未认证拒绝测试。未确认的跨平台真实宿主行为和自动恢复保留待验状态。

## 本机结果

- 联合回归 165/165，包含 23 项运行器测试和 5 项宿主适配测试。
- 固定源码的 macOS ARM64 集成通过产品入口加载，以及明确关闭后替换、运行中 options replacement、强制终止 Bun 宿主和 EndHosts 四条生命周期路径。使用产品注册表、配置校验、运行器与官方 v1.19.35 内核，HTTP 测试入口仅位于 `test/host-fixture`。
- 明确关闭后确认内核结束、租约释放，新宿主默认不运行，只有明确启动才重新运行。其他三条退出路径确认旧内核结束、稳定端口释放、原租约字节不变；替换宿主的明确启动返回 `RUNTIME_OWNER_UNAVAILABLE`。EndHosts 在独立 Go 进程运行，之后 Warm 仍拒绝，不重置上游结束状态。
- 上游宿主、进程树及模块共 455 个文件在测试前后摘要一致；测试通过 Go overlay 增加文件，没有修改缓存源码。固定宿主清单测试 1/1，六份已有官方归档导入和本机认证启停也通过。

```sh
bash test/host-lifecycle.sh
```

该脚本限当前已准备的 macOS ARM64 开发环境，只使用已有源码、工具链和归档，不下载依赖。其他平台的实际 Magpie 宿主集成仍待独立验证。产品页面仍未注册服务或开放控制请求，`attachHostRuntime` 的调用方必须先有受信后台与稳定目录映射。

## 六平台后台验证

实现提交 `f79590f` 的[六平台 CI](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/49729257870)全部通过。四个 macOS/Linux 任务各通过 142 项后台测试，两个 Windows 任务各通过 49 项，均包含 23 项运行器测试和 5 项宿主适配测试。每个平台还通过官方内核的四组离线配置及两轮认证启停，确认宿主包装明确关闭后退出监听已移除。

这覆盖六个平台的后台适配、中断逻辑和原生内核明确启停。实际 stock 宿主替换、EndHosts 与强杀的集成证据仍限本机固定源码的 macOS ARM64；没有将原生内核检查扩大为六平台 Magpie 宿主集成。
