# 自动发布验证记录

自动发布能力先通过无发布演练，随后按用户明确授权发布 `v0.1.0-rc.2`。下文保留演练过程与首次真实发布的独立记录。

## 实现范围

- `release.yml` 由版本标签推送触发公开发布，手动运行只演练。
- 稳定版与 rc 版分流，开发版禁止公开发布，版本、锁文件、发布说明和远程标签严格核对。
- 复用六平台验证，构建与验证并行，公开发布同时依赖两者成功。
- 同一源两次构建复现，Actions 产物按不可变 ID 下载复核，发布前再次按源重建。
- 先上传草稿并下载比对，再公开和读回。匹配草稿可补缺失资产，拒绝覆盖冲突内容，未知写入不在同次运行重放。
- 只有发布 job 申请 contents write，正常演练不会运行该 job。

## 本机验证

- 全部产品测试 533 项通过，41 文件。
- 发布专项与打包共 22 项通过，覆盖稳定及候选版、版本与说明不符、文件摘要、远程字节、标签移动、草稿恢复和丢失响应。
- 官方 actionlint 1.7.12 静态检查通过。旧 1.7.7 因尚不认识当前官方运行器标签而报错，未据此降低运行器架构或屏蔽检查。
- 实际 GitHub 只读适配器探测通过，正确读取固定官方标签，并确认当前项目尚无对应发行版，写入 0 次。
- 初轮本地构建仍为旧候选 SHA-256 `543495b4033cebe5bf288f4714b1c2e6c876b9ff4b894210e385e39e36e6c4f8`，Linux Actions 构建为 `64b26c3d44cbc0b812e65be2b55333616f780ecc155e75b62c9d2547a702b927`。实际比较确认 tar 内容逐字节相同，只有 gzip 头第 10 字节随系统变化。已按 RFC 1952 统一为 255，并加入跨平台固定样本断言。此前判断摘要一致过早，已纠正。旧准备包保留，新构建使用新的摘要文件名。

证据位于 Git 忽略目录 `runtime/automatic-release-validation/`，含 `release-tests.log`、`product-tests.log`、`actionlint.log`、`readonly-github.json` 及本地构建记录。

## GitHub 验证

初始实现 `8871ca2d74460d8beddbea5f8915bccbeccca014` 的常规 CI `51355117748` 六平台全部通过。

初次演练 `51355117890` 的五个平台通过，macOS 15 ARM64 因 GitHub 容量不足未分配运行器而取消，构建及发布均未执行。重跑后仍排队，已停止该次演练。

随后提交 `3dd746f` 将发布默认 ARM64 与主 CI 对齐为 macOS 26，手动入口可选择 15/26，并将构建调整为并行。演练 `51361438970` 的构建、上传和 ID 下载复核通过。本机下载进一步发现上述 gzip 头差异，该演练与其主 CI 已由规范化修复替代，最终规范化演练见下节。

## 最终规范化构建

- 实现提交为 `abbf7a13ff634b60e47979906737d5d7927dcb4a`，主 CI `51363276106` 六平台全部通过。ARM64 与 Intel 曾因容量取消，明确重跑后通过，其余平台成功结果保留。
- 最终无发布演练 `51363289722` 第三次执行整体成功，版本预检、六个平台、可复现构建、上传及按不可变 ID 下载复核全部通过。ARM64 前两次因容量取消，明确单独重跑后通过，其他成功结果保留。公开发布 job 在所有依赖成功后按手动事件规则跳过。
- 实际下载 Linux Actions 产物到 macOS，用相同源重新构建核对成功。规范化归档为 `magpie-proxy-subscription-0.1.0-rc.2-4aa6f8a0b0c5.tgz`，315621 字节，完整 SHA-256 `4aa6f8a0b0c5e0077f3a66410b4b0957bc2d006fb4a5bd614623552e343d4530`。
- 对照演练前后确认远程标签未变、发行版列表仍为空，0 个实际发行版。完整结论为 `proof.json`。
- 证据为 `final-main-ci-run.json`、`final-main-ci-jobs.json`、`final-rehearsal-run.json`、`final-rehearsal-jobs.json`、`github-download-final-verified.json`。旧头差异的证据保留为 `gzip-os-before-fix.json`。

## 演练验证边界

上述无发布演练没有执行实际公开发布分支。草稿创建、上传、公开、重复运行及未知响应的写入路径使用模拟 GitHub 适配器覆盖。真实演练验证版本预检、六平台复用、构建、上传及下载 Actions 产物、同源复核和发布 job 跳过。

## 2026-12-24 · 首次真实预发布

- 按用户「可以创建标签了」的明确授权，在 `2243a9019ce50492a0782ee1f35fe6ad503ce5b0` 创建并推送注释标签 `v0.1.0-rc.2`。该提交只在此前已验证实现上增加验证记录，产品与发布脚本保持一致。
- 标签触发的 [Release plugin 51465120258](https://github.com/fx-an/magpie-proxy-subscription/actions/runs/51465120258) 整体 success。版本预检、构建、六个平台和真实 publish job 全部成功。
- [v0.1.0-rc.2](https://github.com/fx-an/magpie-proxy-subscription/releases/tag/v0.1.0-rc.2) 已公开，`isDraft=false`、`isPrerelease=true`、`isLatest=false`。发布时间为北京时间 2026-12-24 07:55:06，GitHub 原始 UTC 时间为 `2026-12-23T23:55:06Z`。这次发行保留候选版本号。
- 公开资产共两项，归档与配套 SHA-256 文件。重新从公开 Release 下载核对，归档仍为 315621 字节，SHA-256 `4aa6f8a0b0c5e0077f3a66410b4b0957bc2d006fb4a5bd614623552e343d4530`，与规范化演练产物一致，校验文件内容匹配。
- 再次读取远端注释标签，解引用仍指向上述提交。没有移动标签，也没有覆盖已有发行资产。
- 本机 `gh run watch` 曾因读取 annotations 的网络超时退出。随后重新读取 run 与所有 jobs，确认已全部成功，并独立完成公开下载校验。监控命令退出没有作为发布失败结论。
- 原始记录位于 `runtime/automatic-release-validation/`，包括 `tag-release-run.json`、`published-release.json`、`published-release-list.json`、`public-release-verified.json` 和 `public-release-download/`。

首次真实发布覆盖了正常草稿创建、上传、下载校验和公开读回。真实发布中断恢复及重复公开没有主动制造，相关分支继续以专项测试为证。npm 发布尚未接入，方案见 [npm 自动发布接入方案](npm-publishing.md)。
