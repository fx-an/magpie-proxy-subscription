# Requirements and decisions

Status: **working draft — not an approved implementation design**.

## Confirmed by the project owner

1. Build an independent Magpie plugin for proxy subscriptions and dedicated account exits, rather than wait for the upstream feature request to be implemented.
2. Use the public repository `fx-an/magpie-proxy-subscription` and prepare for eventual third-party distribution.
3. Use Cockpit Tools' actual proxy-subscription design as the behavioral reference. Do not arbitrarily reduce the product to a user-installed-core-only design before examining that reference.
4. Clarify the requirements and domain model in documents before implementing the plugin.
5. All account-to-node associations must be managed inside the plugin. The proposed manual copy-and-bind workflow was not approved. A plugin-local label alone is not a real applied association.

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
- The revised integration proposal uses that official Management API from the backend, subject to isolated tests for account identity, lossless updates, read-back, conflict behavior and compatibility. Safe single-account patch/CAS semantics have not been established.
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

The next deliverables are a domain model, a design proposal and an implementation plan. Feature implementation starts only after the project owner approves the proposed design. Publishing a usable release, an npm package, or installing it into the owner's live Magpie profile requires a separate explicit decision.
