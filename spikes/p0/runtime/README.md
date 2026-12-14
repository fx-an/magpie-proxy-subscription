# Throwaway P0: loopback control channel and fake runtime

**This is an isolated component spike, not a Magpie plugin, supported service,
real proxy, or releasable implementation. Do not publish or install it.**

## Run

Uses the standard library only; tested on Node 24 and Bun's Node compatibility:

```sh
node --test spikes/p0/runtime/control.test.mjs
# When the explicitly prepared Bun binary is available:
.tools/bun-1.4.2/bun test spikes/p0/runtime/control.test.mjs
```

Observed locally on macOS: Node **v24.15.0**, **14 passed / 0 failed / 0 skipped**
(approximately 247 ms); prepared Bun **v1.4.2**, **14 passed / 0 failed**
(approximately 161 ms). `node --check` passed for the changed control and test
modules; the previous four-module check passed before this CORS-only change.
These observations describe only synthetic component runs, not browser CORS
enforcement or a real Magpie host.

The tests start only ephemeral `127.0.0.1` HTTP listeners and synthetic Node child
processes. They do not reach external networks, load Magpie, install packages,
read user configuration, read real tokens, or change proxy settings. Every test
has a six-second timeout and `t.after` cleanup for its servers and owned child.

## What the component experiment checks

- No child is started on module construction or a status request. A valid
  authenticated `POST /runtime/start` with exactly `{"confirm":true}` is needed.
- Management binds only to `127.0.0.1`, checks its exact numeric Host and port,
  and requires a random 256-bit bearer control token. Missing/wrong tokens,
  rebinding Host, malicious browser Origin and preflight attempts are rejected.
- Actual business requests bearing `Origin: null` require token authentication;
  that Origin is an opaque/sandbox marker, never an identity. Default strict
  mode returns no CORS access grant and rejects unauthenticated OPTIONS.
- Only fixed `/status`, `/accounts`, `/runtime/start`, `/runtime/stop` routes
  exist. Arbitrary admin paths, query-based routing, extra operation fields,
  unconfirmed actions, invalid JSON and oversized fixed/chunked bodies fail.
- A **synthetic server-only admin key**, distinct from the control token,
  authenticates one fixed upstream providers call. Browser authorization,
  Cookie, Origin and arbitrary headers are not forwarded. Responses project a
  tiny synthetic account DTO; synthetic secret fields and upstream error bodies
  are not returned. No proxy-write passthrough is present.
- Eight concurrent starts produce one owned fake child. Normal stop sends
  SIGTERM to that child only and waits for exit; assertions verify its PID is
  gone. No detach, daemon, global `pkill`, PID-file stale recovery, or process
  adoption is implemented.
- Node's real HTTP fetch of a URL carrying a control-token fragment sends no
  fragment in the HTTP request target. A pure helper models consuming and
  removing it, then a bearer-authenticated request succeeds. This is not a
  browser/options/iframe integration test.

## Explicit optional opaque-page CORS experiment

`startControlService({ ..., allowOpaquePage: true })` enables an experimental
preflight path. The default is `false`, preserving all strict-mode behavior.

- OPTIONS must have the exact loopback Host/port and **exactly** `Origin: null`.
  Only the four existing fixed business paths are recognized, without queries.
- Requested method must match the business operation: GET for status/accounts,
  POST for start/stop. Requested headers must include Authorization, cannot
  repeat, and may name only Authorization (GET) or Authorization/Content-Type
  (POST). Arbitrary paths, headers, methods, other/missing Origins and request
  bodies are rejected.
- An accepted OPTIONS returns empty 204, `Access-Control-Allow-Origin: null`,
  the narrow method/header grant and Vary, **without a bearer token**. This
  preflight does not read accounts, contact the fake admin, start/stop a child,
  or authorize the next request. It only permits the browser to attempt it.
- The actual request must independently authenticate with the control token.
  Only an authenticated fixed-path/method request with Origin null receives an
  ACAO null grant. Missing/wrong tokens, hostile Origins and arbitrary paths
  receive no CORS grant. Neither wildcard origins nor credential grants are
  emitted. The server-side admin key is still never exposed.

The HTTP component tests assert these headers and absence of side effects.
**Node fetch does not enforce browser CORS; Bun/Node tests do not prove that a
real sandboxed browser iframe can use this service.** Actual preflights, browser
local-network policy, iframe navigation, CSP and Magpie's option bootstrap still
need separate browser/integration verification. Because many untrusted frames
can have Origin null, its grant cannot substitute for the bearer credential.

### Separate real-browser follow-up

The sibling [browser fixture](../browser-opaque.mjs) was subsequently exercised
in real Chromium 158: eight checks were true, including opaque-origin CORS,
strict-mode refusal, wrong-token refusal and fake-core start/stop. It uses
synthetic bootstrap data, **not the Magpie bridge**. See the [P0 report](../../../docs/p0-verification.md)
for that result and the independent upstream lifecycle/authorization tests.
Those results do not turn these component tests into a full plugin integration.

## Proposed real bootstrap: NOT validated

The intended first-run flow is a static plugin page using official
`magpie.options.get/set` to create/store its own high-entropy **control token**;
the plugin host reads the same option. The page would navigate to its local
service with the control token in the fragment, consume/remove that fragment,
and subsequently use bearer authorization. The broad Magpie admin key stays in
backend-only storage and must never go in options, a fragment or a page DTO.

**This spike does not prove this flow works in Magpie.** It has not tested the
real options methods or host reload timing, native desktop/web modes, iframe
navigation, CSP and opaque-origin behavior, persistence permissions, or races
between simultaneous first-run pages. A fragment can still be visible to page
scripts/history/extensions until removed; its absence from HTTP does not make
it a universal secret-delivery solution.

## Explicitly unverified / missing

- Real Magpie Management API response schemas, authorization, provider saves,
  account identifiers, no-loss mutations, cross-client concurrency, readback.
- Cross-process startup ownership/lease exclusion. Single-flight is **only
  inside one FakeRuntime object in one Node process**. No stale-PID recovery is
  attempted, and this cannot be used to claim safe host/CLI multi-instancing.
- Magpie/Bun shared-host reload, plugin disable, crash or force-kill cleanup,
  orphan recovery, process-tree teardown, restart restoration or OS guarantees.
  The test verifies explicit Node SIGTERM cleanup, not Magpie lifecycle cleanup.
- Real Mihomo installation, configuration, readiness, routing, subscriptions,
  stable proxy listeners, real credentials, egress and any non-macOS platform.

The fixture's hard-coded account DTO is deliberately synthetic, not a guessed
Magpie DTO. Tests passing are a component result only, not P0 integration or
security approval. A broader implementation requires the remaining gates.
