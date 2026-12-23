# 发布前许可证与来源审计

当前准备 `0.1.0-rc.2`，尚未公开发布。本文核对随包许可与来源，执行结果见[发布验证记录](release-validation-rc.2.md)。

## 项目自身

- 仓库根目录的原创代码和文档使用 [MIT License](../LICENSE)。
- `plugin/package.json` 和 `plugin/package-lock.json` 将项目包标为 MIT。

## JavaScript 依赖

- 当前运行时依赖只有 `yaml@2.9.1`。
- `plugin/package-lock.json` 将该包标为 ISC，并固定了 registry 地址和完整 integrity。
- 发布包需要保留该依赖的 ISC 许可和版权声明。不能把依赖统一表述为项目 MIT。

## 代理内核

- 六个平台资产固定为官方 Mihomo `v1.19.35`，来源地址和摘要见
  [`plugin/src/core-releases.mjs`](../plugin/src/core-releases.mjs)。
- 官方 `v1.19.35` 标签的 [`LICENSE`](https://raw.githubusercontent.com/MetaCubeX/mihomo/v1.19.35/LICENSE)
  是 GNU General Public License version 3。
- 当前分发方式已经限定为插件归档不携带内核，由用户在页面发起官方归档下载或显式离线导入。仓库只保存资产清单和校验值，不把六份内核二进制提交到 Git，也不通过发布工作流重新分发内核。对应的版本源码与上游许可入口记录在插件自带 `THIRD_PARTY_NOTICES.md`。
- 仅有子进程边界、下载地址或 SHA-256 校验不能替代许可证审查，也不能把包含或随附 Mihomo 的发布物标为 MIT-only。

## 本地分发验证

`scripts/package-plugin.mjs` 可生成不含内核二进制、profile、交接文件、测试目录或运行数据的可复现离线归档。归档内包含独立使用说明、项目 MIT、YAML 2.9.1 ISC 和 `THIRD_PARTY_NOTICES.md`。脚本固定依赖版本、校验完整文件摘要、拒绝符号链接、拒绝超过 4 MiB 的单文件、拒绝目录穿越，并写出归档 SHA-256。开发版本标为 `development-validation-only`，`0.1.0-rc.N` 标为 `release-candidate`，两者都不会自动上传或发布。

本地 `test/package.test.mjs` 已通过五项检查，覆盖字节复现、候选阶段及版本约束、独立目录解压运行、损坏依赖/许可证/符号链接拒绝及锁文件一致性。归档保存在 Git 忽略的 `runtime/package-validation/`。

## 当前分发边界

归档不包含 Mihomo、Magpie 源码、测试宿主、用户配置或凭据。原项目 MIT、YAML ISC 与 Mihomo 上游来源说明均随包保留，下载器不会改变内核许可。不要将包含其他内核资产的衍生发行物直接描述为仅有 MIT 许可。

`private: true` 关闭 npm 发布，不妨碍离线归档和本地路径安装。旧 `rc.1` 的六平台证据保留在[验收矩阵](acceptance-matrix.md)，本次候选须重新验证，公开发布、标签和发行资产尚未创建。
