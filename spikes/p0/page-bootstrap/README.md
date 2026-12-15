# P0-B: real Magpie page → options → Bun → local service

**Throwaway opt-in integration probe, not a product plugin.** The private fixture
is loaded only from a synthetic temporary Magpie profile. It has no real admin
key, account, subscription, proxy listener, npm install script or Mihomo process.

## Run

With the same complete fixed-commit source and workspace Go/Bun toolchains as
the other P0 probes, from this repository root:

```sh
bash spikes/p0/page-bootstrap/run.sh
```

The runner overlays only its test file into `internal/gui`; it does not edit
upstream. It starts a real loopback HTTP server with the actual upstream web
Handler, frontend assets, web guard, page bridge, options handlers and Bun host.
It prints a **synthetic web sign-in URL** and a unique ignored completion-file
path. This is not a real Management API admin key.

Open that URL in an owned browser test tab. Before clicking **P0 bootstrap
fixture**, observe `magpie-p0-bootstrap` postMessages from its iframe in the
parent document. The fixture's own page uses real `magpie.ready`, options
get/set and `magpie.service`; no parent bridge is mocked.

The static page's CSP forbids network fetches. First use saves a generated
256-bit control token in its own options, reloads after the resulting real
shared-host restart, then navigates to the declared service with that token in
the fragment. The backend's UI wrapper forwards only three fixed business paths
to the separately tested control component. This extra UI wrapper is fixture
glue, not an adopted production server architecture.

After verifying ready, explicit fake-core start/stop, and reopening after an
options change, write `PASS` to the exact printed completion-file path. Write
anything else to fail. The Go test has a five-minute deadline; it closes its own
HTTP server and real Bun host when done. The marker is a harness completion
signal, not an automated browser assertion suite by itself.

## Observed 2026-12-14

Real Chromium 158 + Bun 1.4.2 + the pinned upstream Handler on macOS:

- The actual Magpie frontend listed and opened the fixture.
- The initial options contained a test-selected port, no token. The page
  generated/persisted its control token through the real bridge. The backend
  received it in the real module function's second options argument.
- The service loaded through the real tokenized web service reverse proxy and
  actual iframe sandbox/CSP. Parent observations verified source iframe and
  `Origin: null`; correct-token fetch worked, wrong token was rejected.
- `history.replaceState` removed the fragment in this browser. The literal
  synthetic canary was absent from served HTML, but reconstructed in its JS
  assertion; this does NOT prove backend-only custody. Options contained
  only controlToken, port and the synthetic generation marker.
- Initial status was stopped/zero starts; clicking start then stop changed only
  the owned fake runtime, with starts=1 and final running=false.
- Setting generation=1 through the actual options handler returned 200. After
  reloading the frontend and reopening the plugin, the backend had a different
  random instance identifier, generation=1, zero starts, and accepted the
  persisted control token. This proves **reopening/reconnecting**, not automatic
  uninterrupted restoration.
- Explicit start/stop was verified again on the replacement host; assertion
  results were saved locally without tokens. Browser space was closed, then
  completion was signaled. Go test exit 0, package runtime 235.042s (includes
  human/agent browser interaction wait, not a startup performance measurement).

Two fixture mistakes were corrected, not attributed to upstream: an unused Go
import caused the first compile failure; the initial HTML canary check included
the full canary literal in its own script and falsely reported leakage. The
final check constructs the expected string from parts and passed on the new
host. **Later root review found that reconstructing it still puts the synthetic
value in frontend memory; the absence assertion is not exclusive-backend
custody evidence.** This historical fixture remains unchanged in behavior; its
earlier security wording is withdrawn, including for the C/D race/reconnect
drivers using it. Corrected random backend-only/four-asset/options evidence is
separately recorded in [native bootstrap](../native-bootstrap/README.md). No real
secret was involved, and this correction did not rerun a browser or fix the
first-run options race.

## What is NOT proven

No native WebKit, remote web deployment, general concurrent first-run convergence,
automatic retry/recovery of an already-open page, lease integration, live core
crash recovery, key revocation, account mutation or real egress was tested.
The fake core was explicitly stopped before the options-driven restart. Never
present this result as the whole product's lifecycle or security approval.

## P0-C: two first-run pages are NOT an atomic initializer

The separately invoked [Ego driver](race-browser.mjs) takes an already-owned
task space and two explicit task-owned Pages. It does not launch a browser,
select a profile or touch user tabs. Import it inside the approved Ego Node
evaluator and pass the printed URL/completion path from a **fresh** run of the Go
fixture, plus those existing task/page handles:

```js
// Replace ABSOLUTE_REPO with this checkout. Reuse your existing task space ID
// after an error; create a task space and its second Page only on first use.
const { runFirstRunRace } = await import('file:///ABSOLUTE_REPO/spikes/p0/page-bootstrap/race-browser.mjs');
const task = await taskSpace(OBSERVED_OWNED_SPACE_ID);
console.log(await runFirstRunRace({ task, first: task.page('p1'), second: task.page('p2'),
  url: PRINTED_P0_URL, doneFile: PRINTED_COMPLETION_PATH }));
```

After checking the returned evidence, use a **separate last Ego invocation** to
close the owned space and signal the bounded Go fixture. Do not finish on an
error; inspect and recover within the same space instead. Node variables do not
persist across invocations:

```js
const { finishFirstRunRace } = await import('file:///ABSOLUTE_REPO/spikes/p0/page-bootstrap/race-browser.mjs');
const task = await taskSpace(OBSERVED_OWNED_SPACE_ID);
await finishFirstRunRace({ task, doneFile: PRINTED_COMPLETION_PATH });
```

The driver holds the two parent-side **real first options GET responses** until
both have returned from the server. It changes delivery timing only: no response
body, API handler, host, bridge or token is mocked. Page A initializes normally;
page B's stale empty-options response is released after A's successful options
write is more than 1.2 seconds old, beyond the real one-second rate limiter.
This is a deterministic schedule of a possible stale-read race, not a claim
that normal tabs always interleave this way.

Observed on the same real Chromium/Bun/upstream baseline:

- A and B both reached ready, but the second initialization replaced the backend
  instance/control token. A's later start request failed while the replacement
  service was alive and serving B.
- B explicitly started and stopped exactly one owned fake core. A's stale
  request did not add a start. Both documents' ready messages passed the normal
  opaque-origin/source/fragment/wrong-token/canary assertions.
- Reloading A's main frontend and reopening the plugin obtained the current
  token and reached the same backend instance as B, stopped with starts=1.
  This is explicit reopening, not an implemented automatic-recovery feature.
- The final driver saved token-free evidence, closed its task space, signaled
  completion, and the Go fixture cleaned up. Final Go package result: **exit 0,
  32.499s**. An earlier manually paced attempt exceeded the five-minute harness
  deadline and correctly exited 1; its final fetch failures were therefore not
  used as evidence of stale-token rejection.
- In that earlier attempt, releasing the second response immediately produced
  an actual 429 and a visible bootstrap error. The rate limiter can refuse a
  close race; it is not CAS and does not prevent the delayed accepted write.

This is a **negative feasibility boundary**, not first-run concurrency passing.
A product needs explicit stale-page/reconnection behavior without replaying
possibly committed mutations. This driver is not product recovery code.

## P0-D: explicit reconnect without parent reload

The same driver now accepts `reconnectInPlace: true`. The throwaway service page
adds **Reconnect without retrying actions**. Its handler accepts only its own
fixed loopback web path, derives the static bootstrap path and `_o` from its
own URL, then navigates itself. It does not inspect/change parent DOM, pass the
control token in postMessage, use an arbitrary return URL or introduce an API.
The existing parent recognizes the iframe and serves a fresh options GET.

Real browser execution after the same delayed two-page token race passed:

- The old page's start failed while B was alive. JS saw `Failed to fetch`, not
  a readable HTTP 401; authentication failures happen before the CORS grant.
- B explicitly started/stopped exactly one fake core. A's reconnect reached
  the same B instance with running=false, starts=1: no automatic action replay.
- A's main document timeOrigin was unchanged, its real options GET count rose
  2→3, and its successful options SET count stayed 1. Reconnect itself neither
  reloaded the parent nor persisted options or replaced the host again.
- The repeated ready message passed origin/source/fragment/wrong-token/canary
  assertions. Token-free runtime evidence was saved; after inspecting it, a
  separate finalizer invocation closed the owned task space and signaled PASS.
  The Go fixture cleaned up and exited **0, 35.334s**.

The bootstrap is still capable of racing on first use; this does not implement
first-use CAS or automatic recovery. The button is web-fixture-only: native
service is different, entries need not be index.html, and Go process restart,
disable/remove, unknown account writes, leases and live cores are not covered.
Keeping this probe as product code still requires design/plan approval.
