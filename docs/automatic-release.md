# 自动发布

工作流为 `.github/workflows/release.yml`，显示名称为「Release plugin」。新增工作流本身不发布现有版本，也不会自动创建版本标签。

## 触发方式

- 推送 `v0.1.0-rc.3` 这样的候选标签，会发布 GitHub 预发布版，不设为 Latest，同时将 npm 包发到 next。
- 推送 `v0.1.0` 这样的稳定标签，会发布正式 GitHub Release 并设为 Latest，同时将 npm 包发到 latest。
- 手动运行只做完整演练，执行六平台验证、两类构建及上传 Actions 产物，两个公开发布 job 始终跳过。
- 普通 main 推送及 Pull Request 不触发公开发布，开发版 `dev.N` 不允许发布。

版本采用 `主版本.次版本.修订号`，可带 `-rc.N`。数字不能有前导零，rc 序号从 1 开始。标签须为插件版本前加 `v`，例如包版本 `0.1.0-rc.2` 对应标签 `v0.1.0-rc.2`。

## 执行顺序

1. 校验标签、manifest、lockfile 和对应版本发布说明，确认目标提交属于 main 历史。
2. 复用 `platforms.yml` 的六平台验证，覆盖后台、真实内核、系统凭据、官方原生账号页及包生命周期。自动发布默认使用与主 CI 相同的 macOS 26 ARM64 运行器，仍要求 ARM64 架构。手动演练可选择 macOS 15 ARM64，以便在某个映像排队时切换。
3. 版本预检后，在相同提交并行构建两份包，统一 gzip 操作系统字段并确认字节一致，再生成 SHA-256、发布说明和内部发布记录。公开发布仍同时等待六平台验证和构建成功。
4. 上传 Actions 构建产物。此时 GitHub Release 尚未创建。
5. 仅标签推送进入发布 job。下载产物后对照同一提交重新构建，核对字节摘要、版本和说明。
6. 重新读取远程标签指向，创建草稿并上传 `.tgz` 和 `.sha256`。
7. 从草稿下载资产逐字节核对，再确认标签未移动，最后公开草稿。公开后再次读回并核对资产。

npm 分发与 GitHub 归档分别构建。`npm-package` 在 Node.js 24.15.0 / npm 11.12.1 中核对根目录公开清单和锁文件，统一临时文件权限后打包，重建核对并安装实际 tarball 验证页面。产物上传后按不可变 ID 下载复核。`npm-publish` 同时等待 plan、六平台、GitHub 构建及 npm 构建成功，通过 OIDC 发布该 tarball，再从 registry 下载比对。GitHub 与 npm 发布 job 无相互依赖，某个渠道失败时可以单独重跑。

只有 GitHub 发布 job 申请 `contents: write`。npm 发布 job 申请 `contents: read` 和 `id-token: write`，通过 npm Trusted Publisher 绑定 `release.yml`，无需长期 npm Token。GitHub 发布使用自带的 `GITHUB_TOKEN`。所有外部 Actions 固定到提交摘要，checkout 不持久化认证凭据。

## 准备版本

同步更新根目录 `package.json` 与 `package-lock.json`、`plugin/package.json` 与 `plugin/package-lock.json` 的根版本和 packages 根版本，以及包内 README。根目录提供 npm 与 GitHub 安装入口，名称、版本、依赖与 `plugin/` 保持一致。根目录使用 `private: false`，离线子目录保留 `private: true`。为版本新增 `docs/releases/<版本>.md`，首行格式如下。

```markdown
# Magpie Proxy Subscription 0.1.0

该版本的功能、安装入口和已知限制。
```

发布说明必须对应当前版本，不能直接使用包含「尚未发布」占位文字的准备记录。候选版示例已放在 `docs/releases/0.1.0-rc.3.md`。

先将变更提交并推送 main，需要公开版本时再推送该提交上的版本标签。以下命令会触发公开发布，只能在决定发布时执行。

```sh
git tag -a v0.1.0-rc.3 -m "Release 0.1.0-rc.3"
git push origin v0.1.0-rc.3
```

不要移动已发布标签，也不要用新内容覆盖既有版本。同一个版本若内容改变，应递增版本后发布。

## 无发布演练

可在 GitHub Actions 页面选择「Release plugin」并手动运行，也可使用以下命令。演练不会创建标签、草稿或公开发行版。

```sh
gh workflow run release.yml --ref main
# 需要切换官方 ARM64 映像时
gh workflow run release.yml --ref main -f macos_arm64_runner=macos-15
```

可在该次运行的 Artifacts 下载 `plugin-release-<运行编号>-<重跑次数>`。其中 `assets/` 包含用户安装包与校验文件，`release.json` 和 `release-notes.md` 为内部记录。构建产物上传后会立即按不可变 ID 下载复核，发布 job 继续使用该 ID。完整重跑生成新产物，单独重跑发布 job 可使用先前成功构建的产物。构建产物可能先于六平台验证生成，不能单凭存在产物判断可发布，应核对整次运行和各平台结果。原生支持范围与实际模型流量验证继续分别记录。

## 失败和重跑

- 验证或构建失败时不会进入发布 job，修复代码后使用新版本或在未发布前重新准备。
- GitHub 运行器排队失败可重跑原任务，不降低架构和验证范围。
- 上传或发布响应失联时保留草稿及当前状态，不在同次执行中重放写入。可在 GitHub 中检查并明确重跑该工作流。
- 重跑遇到归属、说明和摘要完全匹配的草稿，会先校验已有资产，再补传缺失项。不覆盖已有资产。
- 已公开且内容完全一致的版本返回已发布，不重复上传。不同说明、资产、摘要或标签指向会拒绝操作。
- 手工创建或修改的同名发行版不会被自动覆盖，须先核对冲突原因。GitHub 的草稿上传与公开操作并非原子事务，运行期间应避免手工编辑同一草稿。
- 发布后下载核对失败会使 job 失败，此时发行版可能已经公开，需检查实际状态，不要移动标签或重复上传。

npm 产物名为 `npm-release-<运行编号>-<重跑次数>`，其中包含独立 tarball、SHA-256 和 `npm-release.json`。npm 同版本已存在时会下载并核对相同字节，拒绝覆盖或把旧版本重新设为 next/latest。写入响应丢失后只读回，不重复上传。npm 发布 job 使用固定并发组串行处理本包，降低不同标签同时更新分发标签的竞争。

工作流不会分发 Mihomo 内核、用户配置、系统凭据或测试数据，不设置系统代理。npm 的一次账号配置和首次发布状态见 [npm 发布说明](npm-publishing.md)。
