# 发布检查表

## 0.1.0 正式版

- [x] 同步两个清单、两个锁文件、安装入口与 [0.1.0 发布说明](releases/0.1.0.md)
- [x] 固定发布提交 `10631f1738eeb9fbc85de15c5e0fd395ca14918d`，推送标签 `v0.1.0`
- [x] 本机完整回归 550/550，并在隔离配置中验证 npm 归档的页面及 Magpie 注册、停用和移除
- [x] 离线归档与 npm 包逐字节匹配 [GitHub Actions](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/52432802619) 产物
- [x] macOS、Linux、Windows 的 x64 与 ARM64 发布验证全部通过
- [x] [GitHub 正式 Release](https://github.com/fx-an/magpie-proxy-subscription/releases/tag/v0.1.0) 已公开并设为 Latest，下载归档，校验值与构建产物一致
- [x] [npm `0.1.0`](https://www.npmjs.com/package/magpie-proxy-subscription/v/0.1.0) 已公开，`latest` 指向 `0.1.0`，`next` 指向 `0.1.0-rc.3`，下载包与 Actions 产物逐字节一致

首次自动发布尝试中，npm 对 OIDC 上传返回 `E404`。维护者完成网页登录及发包二次验证后，已上传同一 Actions 产物。npm 公开归档的 SHA-256 为 `2af67d8063e1e97fadcdd46fa7ca4cb2c27eb6e9ac5935454b2178f8c14d2880`。OIDC 自动上传仍待用新版本验证。

## 候选版历史记录

`0.1.0-rc.2` 已公开预发布，标签指向 `2243a9019ce50492a0782ee1f35fe6ad503ce5b0`。归档 SHA-256 为 `4aa6f8a0b0c5e0077f3a66410b4b0957bc2d006fb4a5bd614623552e343d4530`。快捷安装和 npm 分发已合入 main，`0.1.0-rc.3` 已首次发布到 npm，通过六平台、无发布演练、公开字节核对及真实 registry 来源安装。其结果独立记录在 [npm 验证记录](npm-release-validation.md)。旧版执行证据见[发布验证记录](release-validation-rc.2.md)及 `PROGRESS.md` 的 2026-12-24 发布记录。

## 已准备材料

- [x] 仓库首页与包内独立 README
- [x] 首次安装、四个开关、内核下载及账号授权说明
- [x] macOS/Linux 与 Windows 安装步骤
- [x] 升级、回退限制与卸载前恢复顺序
- [x] 发布说明、已知限制、隐私及权限说明
- [x] MIT、YAML ISC 与 Mihomo 单独分发来源
- [x] 版本和锁文件统一为 `0.1.0-rc.2`
- [x] 脱敏截图和来源说明
- [x] 发布公告草稿
- [x] 带敏感信息提醒的问题反馈模板

## 放行检查

- [x] 最终候选提交的六平台 CI 全部成功，另有 macOS 15 ARM64 补跑通过
- [x] 两次构建字节相同，完整归档 SHA-256 已记录
- [x] 包内清单、依赖、许可与内容白名单通过
- [x] 独立解压后无需网络安装即可运行
- [x] 官方 Magpie 隔离安装、同路径升级和移除通过
- [x] 文档和包版本一致，无个人数据或真实订阅

## 公开发布操作

- [x] 创建 `v0.1.0-rc.2` 标签与预发布版，上传对应归档及校验值
- [x] 快捷安装改造合入 GitHub 后，官方 Magpie 从公开 GitHub 来源完成隔离安装、停用和移除验证

rc.3 的 npm 公开上传与实际 registry 来源隔离安装已完成，公开 GitHub 来源也单独安装验证通过。首次发包后的分发标签与认证记录见 [npm 验证记录](npm-release-validation.md)。

## 本地构建

```sh
npm ci --prefix plugin --ignore-scripts --no-audit --no-fund
.tools/bun-1.4.2/bun test --timeout 120000 ./test/*.test.mjs
.tools/bun-1.4.2/bun scripts/package-plugin.mjs runtime/release-rc.2
.tools/bun-1.4.2/bun scripts/package-plugin.mjs runtime/release-rc.2-repro
```

归档名含版本和摘要前缀，旁边写出完整 `.sha256`。包内 `DISTRIBUTION.json` 列出文件摘要。构建器只收集列出的产品文件与 YAML 依赖，不含内核、用户配置和测试目录。

## 公开发布时

1. 固定已验收提交，核对工作树是否有影响归档的改动。
2. 选定候选版或正式版本，同步版本、锁文件、包内说明和 `docs/releases/<版本>.md`。构建器支持稳定版、候选版和本地开发版，公开发布拒绝开发版。
3. 在目标提交重新构建验包，记录完整 SHA-256 及测试范围。
4. 创建同版本 Git 标签和发行版，候选版标记 prerelease。
5. 只上传对应 `.tgz` 与 `.sha256`，附发布说明、已知限制及安装入口。
6. 从发行资产重新下载比对 SHA-256，核对页面链接与版本。

已增加[自动发布工作流](automatic-release.md)。推送版本标签后自动执行六平台验证、可复现构建、草稿上传、远程下载校验及公开发布。main 推送不发布，手动运行只做演练。此次增加工作流不自动创建标签或发布现有候选版。[自动发布验证记录](automatic-release-validation.md)区分真实 CI、无发布演练及尚未执行的公开发布分支。
