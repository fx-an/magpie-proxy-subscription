# 发布前许可证与来源审计

状态：**未完成发布批准**。本文记录可核对的来源和仍需处理的分发义务，不构成法律意见。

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
- 当前仓库只保存资产清单和校验值，不把六份内核二进制提交到 Git。正式分发前必须明确采用哪种方式提供内核，并按该方式保留 GPLv3 许可文本、对应源码取得路径或源码包，以及必要的版权和第三方声明。
- 仅有子进程边界、下载地址或 SHA-256 校验不能替代许可证审查，也不能把包含或随附 Mihomo 的发布物标为 MIT-only。

## 当前结论

许可证和来源材料尚未形成可发布包。原版 Web 配对、正式只读入口与真实 macOS 凭据已有隔离实测，固定源码的 native 配对和插件宿主重启也已通过。已安装原生应用完整验收、页面业务写入和正式账号保存继续待验。因此本项目目前仍没有可发布版本。
