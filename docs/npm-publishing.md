# npm 自动发布接入方案

截至 2026-12-24，本项目的自动发布目标为 GitHub Release。npm 发布尚未启用，本文件记录接入方案，不会触发包上传。

## 用户安装体验

本机 Magpie 的帮助已列出 npm 安装入口。包上线后可提供以下命令，实际安装与升级仍需用发布包单独验收。

```sh
# 稳定版
magpie plugin add npm:magpie-proxy-subscription

# 候选版
magpie plugin add npm:magpie-proxy-subscription@next
```

2026-12-24 查询官方 registry，该包名返回 404。名称未被本次查询发现占用，最终可用性由首次发布时的 registry 判定。

## 推荐流程

1. 使用有发布权限的 npm 账号完成首次包建立与发布。账号登录、双因素验证及包归属由维护者确认，不把密码或长期发布令牌放入仓库。
2. 在 npm 包设置的 Trusted Publisher 中关联 GitHub 用户 `fx-an`、仓库 `magpie-proxy-subscription` 和工作流文件 `release.yml`。文件名不带 `.github/workflows/` 前缀。
3. 允许直接执行 `npm publish`。当前新配置默认允许 staged publishing，直接自动发布需要显式勾选对应权限。新配置须在两天内首次成功发布以完成验证，过期后需要重新配置。
4. 为现有标签发布流程增加 npm job，等待六平台校验和分发构建成功后执行，只给该 job 增加 `id-token: write`。
5. rc 版本使用 `npm publish --tag next`，稳定版本使用 `npm publish --tag latest`。手动演练只打包验证，普通 main 推送不发布。
6. 发布后读取 registry 的版本、dist-tag 和包摘要，再下载验证。GitHub 与 npm 分别记录结果，单个渠道失败时只恢复该渠道。已存在同版本时先核对内容，禁止直接当作成功或尝试覆盖。

推荐使用 GitHub 托管 Linux 运行器、固定的 Node.js 24 与兼容 npm 版本。npm 官方要求 Trusted Publishing 至少使用 npm 11.5.1 和 Node.js 22.14.0。发布 job 使用 OIDC，不需要配置长期 `NPM_TOKEN`。包内 `repository.url` 必须正确指向当前 GitHub 仓库。

这一路径包含一次 npm 账号侧设置，之后正常版本发布只需推送版本标签。

## 本项目需要的改造

- 当前 `plugin/package.json` 的 `private: true` 会阻止 npm 发布，需要在准备 npm 版本时调整。
- 现有归档构建器与测试明确校验 `private: true`，须同步修改这些断言及分发文档，保留版本、文件清单和依赖校验。
- 为 npm 增加 `files` 白名单、repository 和其他包元数据，确保只上传产品文件和许可证。
- 当前 GitHub 归档内含 `node_modules/yaml`。本次 `npm pack --dry-run` 得到 61 个文件、0 个 bundled dependency，npm 包不会自动带入该目录。可保留正常 `dependencies` 交由安装器安装，并增加依赖解析的隔离安装验证。
- 用 npm 实际打包结果覆盖模块加载、页面静态资源、后台启动、依赖解析、Magpie 隔离安装和卸载。已有本地路径归档验收不能替代这些验证。
- 当前 `v0.1.0-rc.2` 标签保持已确认的 GitHub 分发内容。后续 npm 改造使用新版本，不移动此标签。

本次只执行官方文档与 registry 只读查询、本机 CLI 帮助读取和 `npm pack --dry-run`。未登录 npm，未修改 private，未发布 npm 包，也未向本机 Magpie 安装 npm 包。

## 官方资料

- [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)
- [npm publish](https://docs.npmjs.com/cli/v11/commands/npm-publish/)
- [npm package.json](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/)
