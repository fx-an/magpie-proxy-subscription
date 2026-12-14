# Magpie Proxy Subscription

A planned third-party Magpie plugin for managing proxy subscriptions and dedicated proxy exits.

一个面向 Magpie 的第三方插件项目：管理代理订阅、选择节点，并为账号提供可复用的独立代理入口。

## Status / 当前状态

**Design in progress. No usable plugin release is available yet.**

本项目刚建立，正在确认需求、领域模型和技术边界。当前没有可用插件，也没有经过验证的安装命令。

This is an independent project, not an official Magpie product. No affiliation or endorsement is implied.

Working requirements and confirmed decisions: [docs/requirements.md](docs/requirements.md). This document is a draft, not an approved implementation design.

- [Domain model / 领域模型](docs/domain-model.md)
- [First-release design proposal / 首版设计提案](docs/design.md)
- [Upstream findings / 源码核查记录](docs/upstream-findings.md)

## Motivation / 目标

Magpie already supports account-specific proxy addresses. This project explores adding subscription and node management without requiring users to maintain a separate proxy port configuration by hand.

Magpie 已支持按账号设置代理地址；本项目计划补齐代理订阅和节点管理，减少手动维护多个本地代理端口的工作。

Background: [Magpie issue #7394](https://github.com/yetone/magpie/issues/7394).

## Design decisions still to confirm / 待确认事项

- First-release scope and supported platforms.
- Whether to use a user-installed proxy core or manage its installation.
- How dedicated exits integrate with Magpie's existing proxy settings.
- Subscription refresh, stable node identity, and failure behavior.
- Core distribution and license compliance, if applicable.

Implementation starts only after the initial design and plan are reviewed.

## Security / 安全

- Never submit real subscription URLs, proxy passwords, private keys, or AI account credentials in issues, logs, screenshots, or commits.
- Examples and tests must use synthetic data, not personal subscriptions or accounts.
- The design must explicitly address local API authentication, secret storage, and failure behavior; no security guarantees are claimed at this stage.

## Licensing / 许可

No project license has been selected yet. An open-source license will be chosen before release. Any third-party proxy core will require a separate license and distribution review.
