# npm 发布说明

`0.1.0-rc.3` 已首次发布到 npm，并通过官方 Magpie 的真实 npm 来源隔离安装。六平台验证、公开包字节核对和安装结果记录在 [npm 验证记录](npm-release-validation.md)。账号侧 Trusted Publisher 配置仍待完成，后续须用新版本验证真实 OIDC 自动上传。

## 安装

候选版使用以下命令。尚未发布稳定版本，建议显式选择 next 或固定版本。首次创建包后 latest 也指向 rc.3，其清理因认证窗口故障中止，当前标签状态见验证记录。

```sh
magpie plugin add npm:magpie-proxy-subscription@next
```

Magpie 使用自带 Bun 安装包和依赖，无需用户另装 Node.js 或执行 npm install。已有本地路径或 GitHub 安装应先按[升级说明](install-upgrade-remove.md)处理，避免重复注册。

## 分发结构

- 根目录 package.json 为公开清单，入口为 plugin/index.mjs，通过 files 白名单包含页面、后台、许可证和包内 README。publishConfig 固定官方 registry 和 public。
- plugin/package.json 继续保留 private，供已有含 YAML 的离线归档使用。两个清单的名称、版本、依赖和页面能力保持一致，根目录页面路径增加 plugin 前缀。
- 根目录和子目录各有锁文件，固定相同 YAML 版本与完整性值。npm 安装器安装声明的依赖，npm tarball 不携带 node_modules、内核或用户数据。
- npm 包由临时规范化目录生成，文件统一权限，禁止生命周期脚本和源文件符号链接。版本说明、锁文件、文件清单、重复构建、上传后下载和发布后字节摘要都分别核对。

## 首次发布

首次发布使用维护者明确授权的 npm 账号，需要登录官方 registry，并按 npm 提示完成双因素验证。登录和验证码不进入仓库或日志。

```sh
npm login --registry=https://registry.npmjs.org/
```

先完成候选提交的六平台验证、npm 构建与隔离安装，下载对应的 Actions npm 产物并同源核对，再首次发布已验证的 tarball。

```sh
npm publish /absolute/path/to/verified-package.tgz \
  --registry=https://registry.npmjs.org/ --access=public \
  --tag=next --ignore-scripts --fetch-retries=0
```

这条命令会公开包，候选版本明确指定 next。首次创建包后仍须只读核对全部分发标签，本次额外出现的 latest 已记录。响应中断时先读取 registry 并下载核对，不直接重复上传。

## npm 账号的一次设置

首次包建立后，在包的 Settings 中添加 GitHub Actions Trusted Publisher。

| 字段 | 值 |
| --- | --- |
| Organization or user | fx-an |
| Repository | magpie-proxy-subscription |
| Workflow filename | release.yml |
| Environment name | 留空，当前 npm job 未声明 Environment |
| Allowed actions | 允许 npm publish |

新 Trusted Publisher 配置默认支持 staged publishing，直接自动发布须允许 npm publish。当前官方说明要求新配置在两天内首次成功发布以完成验证，过期后需重新配置。无需把长期 NPM_TOKEN 放进 GitHub Secrets。

同版本已存在时工作流只做读回核对，不进行上传，因此同版本重跑不能证明 OIDC 授权可用，也不会验证新 Trusted Publisher。应使用下一个新版本完成真实自动发布验证。

## 后续自动发布

工作流为 `.github/workflows/release.yml`。

1. 同步两个 manifest 和两个 lock 的版本，增加对应版本说明，提交并推送 main。
2. 推送相同版本的 v 标签。手动运行只演练，main 推送不公开发包。
3. npm-package 在固定 Node.js 24.15.0 / npm 11.12.1 下构建并复现 tarball，安装实际包验证页面，再按不可变 artifact ID 上传和下载核对。
4. npm-publish 等待六平台和两类构建成功，仅这个 npm job 授予 id-token write。发布前后核对远程 GitHub 标签，通过 OIDC 发布 tarball，rc 使用 next，稳定版使用 latest。
5. 从 registry 读取版本完整性值，再下载 tarball 核对字节。上传后仅版本 404 会按 10 秒间隔等待，最多 13 次读取。其他错误或冲突立即失败。已有同版本且字节相同则跳过写入，写入回执丢失只做读回，同次执行不会再次上传。

GitHub Release 与 npm 两个发布 job 无相互依赖，可单独重跑失败渠道。npm 发布串行处理同一包，拒绝把分发标签退回更旧版本。公开写入跨服务不具备事务性，一个渠道成功、另一个失败时须分别记录和恢复。

## 官方资料

- [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)
- [npm publish](https://docs.npmjs.com/cli/v11/commands/npm-publish/)
- [npm package.json](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/)
