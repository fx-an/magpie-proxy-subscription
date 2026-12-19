# Requirements and decisions

Status: **design direction approved for isolated P0 validation on 2026-12-14; P1 development approved on 2026-12-15, live writes and release remain gated**.

## Confirmed by the project owner

1. Build an independent Magpie plugin for proxy subscriptions and dedicated account exits, rather than wait for the upstream feature request to be implemented.
2. Use the public repository `fx-an/magpie-proxy-subscription` and prepare for eventual third-party distribution.
3. Use Cockpit Tools' actual proxy-subscription design as the behavioral reference. Do not arbitrarily reduce the product to a user-installed-core-only design before examining that reference.
4. Clarify the requirements and domain model in documents before implementing the plugin.
5. All account-to-node associations must be managed inside the plugin. The proposed manual copy-and-bind workflow was not approved. A plugin-local label alone is not a real applied association.
6. Proceed with the revised backend Management API design and isolated P0 probes. Do not create keys in the owner's live profile, change real account proxies, install/upgrade the owner's Magpie, or publish a usable release under this approval.
7. Keep stock Magpie and investigate a constrained first release; do not add upstream APIs, adopt a compatible fork or use a companion configuration editor as a workaround.
8. On 2026-12-15 the owner selected “允许整理旧记录，继续验证”: effective model settings, limits and other account proxies must remain unchanged, while Magpie may normalize old internal records under its own save rules. This permits further isolated validation, not a blanket preservation guarantee, a supported-state whitelist, ordinary Claude client-file synchronization or production implementation.
9. After the native offline build gate reported a missing pinned Wails dependency, the owner selected “允许补齐构建缓存，继续隔离验证”. This permits downloading fixed upstream Go build dependencies into the project cache with existing go.sum verification, then isolated native tests. It does not permit changing module versions/lockfiles, installing system tools or Magpie, downloading a proxy core, or touching real accounts.
10. The owner subsequently selected “允许固定官方内核的隔离验证” for the specifically identified official Mihomo v1.19.35 macOS ARM64 asset: checksum-verified download and bounded execution in a temporary directory with synthetic local configuration, to check locks, exit and restart. No real subscriptions/accounts, system proxy/TUN, service registration or installation into the existing Magpie is authorized. This is a separate P0 experiment, not a production installer or general core-running approval.
11. For the first release, the owner expects no more than five independently active exits (“5个以内”). This is the intended initial usage scale, not a measured performance result.
12. Given that scale, the owner chose one independent core instance per exit (“每条出口独立实例”), sharing the verified executable artifact rather than downloading a copy per exit. This confirms an architecture direction for the next design revision, not the complete supported-account scope or product implementation approval.
13. Asked which account types the first release should bind, the owner expects all types (“应该所有类型都可以把”), not a Codex-only product. Record this as the intended type-agnostic outcome, not permission to ignore preservation rules, claim unvalidated coverage or allow Claude client-environment side effects. Whether a release with restricted write coverage would be acceptable remains unconfirmed; existing official entry points must first be audited and any real gap explained.
14. On 2026-12-15 the owner accepted stock Magpie synchronizing the managed Claude Code proxy environment, including removal of managed variables on final unbind. Disclose the effect. This does not authorize direct client-file edits, changing isolation mode or writes to a live profile.
15. On 2026-12-15 the owner accepted a shared cross-process plugin write lock, fresh configuration checks before and after saving, and a warning to avoid editing the same provider elsewhere. The stock API still permits external lost updates. Unknown outcomes must never trigger automatic retries or rollbacks.
16. On 2026-12-15 the owner approved local P0-G/H commits, the v0.1.0 implementation plan and starting P1, with progress recorded in local files.

17. On 2026-12-16 the owner clarified that Windows, Linux and Intel Mac must be supported. Platform and architecture coverage must remain an implementation target, with native validation recorded separately from artifact verification or Rosetta checks.
18. On 2026-12-16 the owner selected the MIT License for this project's original code and documentation. Third-party materials and separately managed proxy cores retain their own licenses and distribution requirements.
19. On 2026-12-19 the owner reiterated that upstream Magpie changes are not a viable dependency because the original feature issue received no response. Continue through stock extension points and independently implemented plugin functionality. The owner has also authorized upgrading the local Magpie for experiments. This supersedes the earlier installation restriction only for that local experiment, while live account writes and public release remain separately gated.
20. The owner subsequently designated a real Codex Team account for acceptance and selected the option permitting a temporary `admin local` key. This authorizes the specified account's temporary binding, restoration and local release through the official API, with the test key revoked afterward. The backend and installed macOS native page have completed this flow. It does not authorize other live accounts, real model requests or public release. The intended account-type and platform coverage remains unchanged.

Upstream use case: [Magpie issue #7394](https://github.com/yetone/magpie/issues/7394).

## Intended user outcome

Import a proxy subscription, choose its nodes, and give different Magpie accounts independent exits without manually maintaining external proxy port configurations. A configured dedicated exit must not silently become a direct connection when its node or core is unavailable.

The implementation must distinguish these separate concepts:

- The AI account an agent is signed in to.
- The AI account Magpie actually chooses for a gateway request.
- The network proxy exit assigned to that chosen account.

This project adds network proxy management. It must not imply that choosing an exit also changes Magpie's AI-account routing or an agent's login identity.

## Reference and implementation policy

- Reference Cockpit's behavior and domain constraints, not copied implementation code or UI text.
- The inspected Cockpit manifest declares `CC-BY-NC-SA-4.0`; it must not be treated as MIT-licensed source. Any proposed reuse requires separate license review.
- Independently implemented plugin code and any separately managed proxy core have distinct licensing and distribution questions. A subprocess boundary alone is not a license-compliance guarantee.
- Magpie facts are currently based on upstream commit `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`. The user's older installed binary is not a validated development target.

## Known Magpie integration constraints

- Magpie supports an independent plugin page and a local service supplied by its host module.
- The normal page bridge does not expose general configuration-write permissions; do not assume it can save account proxy bindings.
- A separate, documented Management API exists under `/v1/magpie/admin/`. An explicitly authorized backend can list providers/accounts and save provider settings. This is different from a page bridge or direct GUI API access; it requires a user-granted management key with broader-than-proxy permissions.
- The revised integration proposal uses that official Management API from the backend. P0 now reproduces destructive omission and stale-writer lost updates; `provider/save` must not be treated as single-account PATCH/CAS. The limited fixture-form success is not proof of a generic safe adapter. See [P0 evidence](p0-verification.md).
- The shared plugin host can start lazily and restart after plugin changes. A declared page service is not an operating-system daemon or a singleton guarantee.
- Starting a core unconditionally during module initialization risks duplicate processes, including from ordinary CLI invocations. The design must establish process ownership, single-instance behavior and shutdown semantics.
- Do not edit user credential stores, account tokens, or an existing proxy client's configuration to make the integration work.

## Items the design must resolve

- Cockpit-equivalent subscription formats and optional policy groups.
- Core acquisition, integrity checks, supported platforms, updates and recovery.
- Subscription refresh, stable node identity, removed nodes and binding snapshots.
- Exit allocation, loopback listener stability and ownership.
- The supported path for connecting exits to Magpie's account proxy settings.
- Service authentication, secret storage, subscription fetching boundaries and log redaction.
- Behavior when the page closes, the plugin host restarts, the plugin is disabled, Magpie exits, or the core crashes.
- Install, upgrade and uninstall behavior, including surviving Magpie proxy references.
- Compatibility requirements and a verifiable first-release acceptance checklist.

## Approval gate

The project owner approved P0 experiments and starting P1 local development. The P0 findings must be resolved before opening real binding writes. Any changed product guarantees need review; publishing a usable release, an npm package, or installing it into the owner's live Magpie profile requires a separate explicit decision. P0 must not silently fall back to manual association or direct configuration-file writes.
