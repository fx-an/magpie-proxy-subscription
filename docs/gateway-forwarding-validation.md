# 官方网关完整数据链验收

2026-12-20，`test/gateway-forwarding-isolated.mjs` 使用本机已安装的官方 Magpie `0.1.6758`、产品绑定协调器、产品稳定入口及固定官方 Mihomo `v1.19.35`，完成一次本机合成 completion 和一次节点故障检查。

## 已验证的调用路径

```text
POST /v1/chat/completions
  → 官方 Magpie 的合成 API Key 供应商
  → 正式 Management API 写入的 accountProxies
  → 产品稳定回环入口
  → 产品导入及启动的官方 Mihomo
  → 带认证的本机 HTTP 节点
  → 本机模拟供应商
```

成功响应为 HTTP 200，正文与模拟供应商固定回复一致。节点单独检查 CONNECT 目的地、认证及隧道内的 POST 首行。目标检查供应商认证和模型名，并确认没有收到节点代理认证。节点与目标分别计到一次 completion。

关闭节点后，第二次网关请求返回 HTTP 502。目标与节点的成功请求计数仍各为一。测试供应商关闭原地重试，以便在有界时间内观察失败。脚本客户端允许最多 60 秒等待，此设置不改变产品超时或 Magpie 默认重试行为。

随后通过产品协调器恢复原代理并解除加密绑定引用。整份供应商持久文件在排除官方保存时间 `edited` 后，与开始绑定前一致。临时管理密钥经官方 CLI 撤销并读回确认不存在，隔离 Magpie 已退出，三个测试端口可重新绑定。

## 隔离与限制

- 所有身份、API Key、消息、模型及响应均为合成数据。没有调用真实模型或访问日常账号。
- Magpie 使用全新 HOME、XDG 目录和配置。macOS 沙箱拒绝日常 HOME 内容访问及非回环出站，发现和更新关闭，系统钥匙串禁用。
- `vendor.synthetic` 为测试逻辑主机，由本机节点连接到测试拥有的回环目标。该检查没有验证公网 DNS、TLS、供应商可达性或真实账号池的故障转移。
- 模型目录写入隔离缓存，供应商的编辑模型选择保持为空。没有放宽产品 DTO 检查，也没有修改官方 Magpie。
- 此脚本为显式 macOS 隔离验收。六平台分别运行的官方内核传输、原生账号页面和安装流程仍按各自 CI 结果记录。

## 复跑

先准备当前平台已校验的官方 Mihomo 归档，位置与 `test/core-forwarding-native.mjs` 的本机验收一致。

```sh
.tools/bun-1.4.2/bun test/gateway-forwarding-isolated.mjs \
  /Applications/magpie.app/Contents/MacOS/magpie
```

脚本只接受固定 Magpie 和 Bun 版本，证据保存在其输出的私有临时目录。完整日志为 `runtime/gateway-forwarding-isolated-final.log`。

## 失败记录

早期合成夹具将模型目录误写为编辑模型选择，触发 `ADMIN_UNSUPPORTED_DTO`。按上游目录缓存格式修正夹具后，严格准入通过。随后首轮成功请求已通过，但节点故障检查在脚本原有 15 秒期限被取消，没有计为失败响应验收成功。关闭测试供应商原地重试并使用 60 秒脚本等待上限后，正式网关返回 502，完整恢复与清理通过。相关记录分别为 `runtime/gateway-forwarding-isolated-sixth.log`、`runtime/gateway-forwarding-cache-fixture.log` 和 `runtime/gateway-forwarding-no-retry.log`。
