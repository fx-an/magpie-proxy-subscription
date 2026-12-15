# P0 native bootstrap: isolated real WKWebView chain

**2026-12-15 · throwaway isolation spike only. No product implementation.**

## Current result: native chain observed, narrowly

After separately approved locked-cache completion, the existing stock WKWebView gate and a new overlaid full-chain test passed. The full-chain test uses a **hidden Wails/WKWebView window**, `ActivationPolicyProhibited`, the actual stock `Handler`/`ownWindow`, complete stock parent page/assets, stock `pluginpages.js`, stock page SDK, real options handler, and real Bun host. It does not launch an installed `.app` or call `gui.Run`/`startBackend`. The only addition to the stock parent document is a [DOM test driver](driver.js) that clicks its real plugin-page button, observes token-free messages from the actual iframe, and submits test reports. It never answers SDK messages, replaces fetch/API methods, or fabricates backend responses.

The [native fixture](fixture/package.json) navigates from the genuine static bootstrap to its known options-selected exact loopback UI because native `magpie.service` is empty. It uses an independent tightly scoped HTTP UI wrapper around the unchanged prior control component. It does **not** change the stock page CSP, parent sandbox, SDK, API, or old control channel. Its direct HTTP UI explicitly declares the exact loopback `connect-src`, `sandbox allow-scripts`, and `frame-ancestors wails://localhost`; there is no broad-origin fallback or Origin translation.

Observed in both corrected final repetitions, with [structured evidence](evidence/native-summary.json) and the [sanitized full capture](evidence/native-canary-final.txt):

- Parent protocol `wails:`, native SDK service empty, and the report's source is the actual tracked iframe. Both bootstrap and HTTP UI messages arrived with `event.origin === "null"`.
- No preseeded token: the real SDK generated a synthetic private 256-bit token, performed **2 options reads / 1 options write**, then reloaded the bootstrap through the genuine shared-host restart. Backend audit recorded a no-token module initialization followed by a token-bearing initialization. This is **one page's successful first use**, not CAS or race recovery.
- Actual WKWebView HTTP requests carried **`Origin: null`** unchanged. Independent Bun audit recorded missing-key GET `/status` → **401**, wrong-key GET → **401**, and correct-key GET → **200**, stopped with **starts=0**. Browser JS only observed failure for unauthorized fetches; it did not need to read those CORS-blocked 401 bodies. The exact status codes come from backend evidence of those actual browser requests, not Node/Go substitute probes.
- The harmless root HTML/framing-probe GETs and the initial authenticated status all observed stopped/starts=0. Opening warmed Bun and listeners but did **not** start the fake core.
- WKWebView successfully removed the fragment (`history.replaceState`). The corrected backend generates a random synthetic admin canary **only in the Bun module**. Before serving, it checks HTTP UI HTML, both bootstrap assets, the appended parent driver and options for that value or the superseded deterministic spelling/assembly; it audits only `frontendAndOptionsAbsent=true`, checked-assets count and a random-canary flag. No frontend code receives or computes this canary. The Go oracle requires that audit as well as real authenticated route results. This is a fixture-specific invariant, not a general secret-flow proof. No real management credential, provider/account save, subscription or real core was used; `/accounts` is not forwarded by this wrapper.
- After the zero-start status, the owned test driver explicitly commanded the iframe's real **start** then **stop** buttons. They produced running/starts=1 then stopped/starts=1, with the same actual opaque HTTP Origin. These are **programmatic DOM test clicks**, not trusted human gestures and not proof of gesture-gated SDK capabilities. No action was automatically replayed by bootstrap.
- Each final repetition ended the real Bun host, then observed **`hostRunning=false uiClosed=true`**. The fake runtime's stop completed after its owned child exit and reported stopped/starts=1. Stock `runAppKit` also checked that its uniquely named WebKit/cache process left no matching folders in the real account home.

| Completed run | Result |
| --- | --- |
| Stock native gate after authorized cached-dependency download | Test 3.35s, package 4.880s; total 145.22s including download/build; exit 0 |
| Initial full-chain experiment, **superseded canary check** | Test 3.22s, package 4.670s; total 26.28s; exit 0 |
| Initial repetitions, **superseded canary check**, atomic exit state/cleanup assertions | Tests 3.32s and 2.42s; package 7.265s; total 33.51s; exit 0 |
| Corrected final repetitions, random backend-only canary and four-asset/options audit | Tests 3.35s and 2.12s; package 7.205s; total 34.77s; exit 0 |
| Root independent cache-only corrected full chain | Test 3.16s; package 4.630s; exit 0; hostRunning=false/uiClosed=true |

The first full-chain run needed no navigation/CSP/auth workaround. Harness-only review made the shared exit code atomic and added explicit host/UI closure and harmless HTML GET assertions. A further review caught that the original DOM canary check reconstructed the deterministic synthetic canary from string fragments in frontend JS. That **did not satisfy backend-only custody** even though the literal was absent from HTML. Those early runs are retained as superseded, not the final security evidence. The correction removes all client canary knowledge, uses a random backend-only value, and moves the checks into Bun/Go. No multi-page race campaign or product recovery implementation was added. Native linking warned about duplicate `-lobjc` and macOS 15.0 object deployment targets against the 11.0 linker target; these warnings remain in evidence and did not fail these runs.

### Reproduce from the populated cache, offline

```sh
bash spikes/p0/native-bootstrap/native.sh      # one full-chain run
bash spikes/p0/native-bootstrap/native.sh 2    # two identical bounded runs
bash spikes/p0/native-bootstrap/gate.sh        # existing stock capability test
```

[native.sh](native.sh) uses `CGO_ENABLED=1`, no `nogui`, cached absolute Go 1.26.8 with `GOTOOLCHAIN=local`, `GOPROXY=off`, `-mod=readonly`, and a generated overlay mapping only the [new test](p0_native_bootstrap_test.go) into an otherwise nonexistent stock test filename. HOME, CF/WebKit, Codex and Claude locations are isolated before native child init; `MAGPIE_NO_KEYCHAIN=1`. The child applies the stock offline transport guard before Handler creation. Stock background model/catalog URL attempts were refused by that guard; this is not a successful external model request. The Bun host reported its normal automatic observation of the already-configured system proxy; fixture business traffic remained fixed loopback only.

The approved [download-capable gate](online-gate.sh) is a separate explicit entry point, **not required or invoked by native.sh**. It does not install system software or a real core. [Stock-gate evidence](evidence/stock-native-gate.txt), [first full-chain evidence](evidence/native-first.txt), and [direct-network failure](evidence/online-direct.txt) preserve the sequence. Committable captures replace repository and per-user temporary prefixes with `<REPO>`/`<TMP>`; raw local `.log` captures are ignored, not deliverables.

Root review subsequently added `P0_ALLOW_BUILD_DOWNLOAD=1` as an explicit opt-in for that separate online gate; without it the script exits 2 before any build/download. The cache-only native runner needs no such variable. Earlier approved download captures predate this guard; adding it did not rerun or broaden downloads.

### Limits and validation

This proves only the controlled current pinned-source macOS/WKWebView path. It is not an installed-version compatibility claim, real-account/admin API validation, proxy/subscription health claim, first-use CAS, multi-window coordination, restart/reconnect recovery, ownership lease, disable/remove flow, crash cleanup, or production security design. The private control token can explicitly start/stop the owned fake runtime; the **initial page action is read-only status**, not a claim that this token is intrinsically read-only.

All 14 previously recorded stock-source hashes still match, and stock module SHA256 values remained unchanged in the approved gate and every full-chain run. `gofmt -l` is empty, all three shell scripts pass `bash -n`, new JavaScript passes Node syntax checking, and whitespace checks pass. The corrected test ran twice and was then independently rerun by root; no race-detector or broad package suite was claimed. All task jobs were collected and owned runtime resources closed. Root reviewed the handoff, added the explicit online opt-in, redacted system proxy/bypass values from captures and repeated the full 14,240-file stock archive comparison before integration.

## Initial offline result (historical)

Initially the requested real WKWebView/Wails experiment could not reach compilation with the then-allowed cached dependencies. The exact stock module dependency `github.com/wailsapp/wails/v3 v3.0.0-beta.24` was not present as source or a zip in the designated Go module cache. Its cache directory contained only `.mod`, `list`, and `.lock`. A workspace-wide path search found no alternate Wails module source. In that round no dependencies were downloaded, no Xcode was installed, no real Magpie application was launched, and no browser was substituted for WKWebView.

The first native capability gate failed in **0.38 seconds, exit 1**, during dependency setup, before the stock test binary, AppKit window, parent bridge, or Bun fixture ran. This was **not** evidence of a WebKit navigation/CSP failure or success. At that point the requested no-key rejection, correct-key status, zero fake-core starts on open, and optional explicit in-frame start/stop were **unmeasured on native**; the later approved evidence is above.

The final isolated-script rerun reproduced the same missing-Wails setup failure in **0.34 seconds, exit 1**. One intermediate runner error (`GOSUMDB=off` blocked cached toolchain verification at `go version`) was corrected by removing that runner setting; it is not attributed to Wails/WebKit. No package or toolchain installation was attempted as a remedy in that offline round.

## Approved build-cache follow-up

The user subsequently explicitly allowed filling the project Go build cache with the fixed stock versions verified by the existing `go.sum`, solely to continue this isolation probe. This does not authorize module/version changes, system software installation, an existing Magpie app, real profiles/accounts/subscriptions, or a real proxy core. The original offline [gate](gate.sh) and its failure evidence remain unchanged.

The separately authorized [online gate](online-gate.sh) uses the already-cached absolute Go 1.26.8 binary with `GOTOOLCHAIN=local`, `GOPROXY=https://proxy.golang.org` (no direct/VCS fallback), normal `GOSUMDB=sum.golang.org`, `CGO_ENABLED=1`, and `-mod=readonly`. It downloads only dependencies demanded by the same selected stock test, not `go mod download all`. An exit trap requires stock module-file hashes to remain unchanged.

The first approved attempt reached the fixed public Wails zip URL but timed out on the direct TCP connection to port 443: **30.28s, exit 1, dependency setup failed before compilation**. This is a network reachability result, not a native-engine result. Module hashes remained `go.mod: cc38f10a5700c234cc05b71491c247aa60cb71b8426d7b990d8ae8d56310495a`, `go.sum: 80e59d941bbca6efbe53f648a244f87d022a141d9e65438553d733af76a2595f`.

The required web-access prerequisite check returned exit 0 and reused the existing shared Edge connection; no tab, login, site operation, proxy restart or replacement profile was used. Network diagnosis found no HTTPS proxy environment variable, while `scutil --proxy` explicitly named an already-configured loopback HTTP/HTTPS proxy. A capped direct HEAD probe to the identical module URL also timed out. Only the parent-authorized single command-scoped correction to use that known system proxy is allowed; it does not change the Go module origin or disable TLS/checksum verification.

## Exact boundary and evidence

- Source supplied for this task: archive checkout `.cache/upstream-d4ac6cbf`, declared upstream commit `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`. This directory is **not an independent Git repository**; a Git revision lookup there resolves to the enclosing probe repository and must not be used as upstream identity.
- Native prerequisite observations: `xcode-select -p` → `/Library/Developer/CommandLineTools`; Apple clang 17.0.0, darwin/arm64; system Go 1.25.1, cached selected Go 1.26.8. CLT exists; this does not itself establish that all native linking dependencies work.
- [First attempt](<../../../spikes/p0/native-bootstrap/evidence/first-attempt.txt>) records the setup error and time. [Gate rerun](<../../../spikes/p0/native-bootstrap/evidence/gate-rerun.txt>) records the reproducible isolated environment and outcome.
- [Source hashes](<../../../spikes/p0/native-bootstrap/evidence/source-hashes.txt>) identify the inspected local source bytes; they are not an independent attestation of upstream Git provenance.

Run from the probe repository root:

```sh
bash spikes/p0/native-bootstrap/gate.sh
```

The [minimal gate](<../../../spikes/p0/native-bootstrap/gate.sh>) runs the existing stock test only:

```sh
CGO_ENABLED=1 GOPROXY=off GOTOOLCHAIN=go1.26.8 GOWORK=off \
  go test -mod=readonly ./internal/gui \
  -run '^TestPluginPageLoadsItsFilesInTheWindow$' -count=1 -v -timeout=3m
```

Its other pinned variables are repo `.cache/go`, `.cache/go-build`, `runtime/go-tmp`, and an owned `.run-home` for HOME/USERPROFILE/CODEX_HOME/CLAUDE_CONFIG_DIR/XDG/CFFIXED_USER_HOME, with `MAGPIE_NO_KEYCHAIN=1`. No `nogui` tag. Stock `runAppKit` would uniquely name its child executable and provide child-specific XDG/CFFIXED homes; the stock test uses `ActivationPolicyProhibited`. The failed setup never reached that child. No CUA permission request, focus operation, real profile, credential, core, subscription, or installed `.app` was involved.

## Initial static audit (historical; runtime results above)

1. **Native transport:** [app initialization](<https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/app.go#L435-L469>) passes the real `Handler` through `ownWindow` to Wails assets. [ownWindow](<https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/window_peer.go#L13-L28>) sets loopback RemoteAddr and a private native-scheme context; it is not a network listener. A future throwaway test must instantiate `application.New` directly, not call `gui.Run`, which also starts backend/rewiring, app integration and registration paths.
2. **Actual parent, not a synthetic responder:** [pluginpages](<https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/assets/pluginpages.js#L89-L113>) creates a sandbox `allow-scripts` iframe, no same-origin, no-referrer. Its [message dispatch](<https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/assets/pluginpages.js#L151-L224>) selects the actual tracked iframe by `ev.source`, obtains options via the real parent `api` function, and only then replies. [api transport](<https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/assets/app.js#L133-L151>) is a relative JSON fetch to `api/…`, not an invented Wails RPC.
3. **Native has no web service URL:** [plugin-page API](<https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/pluginpage.go#L495-L520>) supplies `service` only when `web` is true. [SDK ready](<https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/pagebridge.js#L206-L237>) defaults service to empty; options get/set are actual postMessages. The existing [web bootstrap](<../../../spikes/p0/page-bootstrap/fixture/page/app.js#L5-L19>) explicitly errors without `magpie.service`, so it is not a native fixture.
4. **Static bootstrap cannot directly fetch:** [pagePolicy](<https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/pluginpage.go#L247-L272>) forbids connects, child frames, workers and forms and permits only the plugin's own assets. [API guard](<https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/pluginpage.go#L468-L485>) rejects opaque frame API requests; the normal API is not a secret fallback. The source-supported candidate is navigation of this iframe to a fixed `http://127.0.0.1:<validated options.port>/` UI after the real bridge handshake; actual WKWebView acceptance is untested.
5. **Opening HTML really warms Bun:** [servePluginPage](<https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/pluginpage.go#L367-L412>) calls `pageHost` for hosted entry HTML. [pageHost](<https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/pluginpage.go#L328-L365>) runs real `plugin.Warm` with a two-minute background bound, waiting up to seven seconds for the response. [Warm](<https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/host.go#L1028-L1042>) starts/reuses the shared host. Thus “opening a page starts no process” would be wrong; the desired invariant is **no fake core start**, not no Bun warmup. Existing [fixture server](<../../../spikes/p0/page-bootstrap/fixture/server.mjs#L7-L24>) constructs `FakeRuntime`, starts service listeners only when a token exists, and calls no fake-core start at initialization. This is source inference, not a native zero-start observation.
6. **Options writes are lifecycle effects, not CAS:** [options handler](<https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/pluginpage.go#L661-L720>) rate-limits sets and calls `SetPageOptions`; [SetPageOptions](<https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/plugin/page.go#L384-L405>) uses `SetOptions` for hosted modules, restarting the shared host. Native capability work does not repair the prior first-run race.
7. **HTTP UI requires its own carefully scoped policy:** native requests do not pass [web service policy rewriting](<https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/pageservice.go#L36-L53>), which explicitly documents WebKit opaque-origin problems with `connect-src 'self'`. The controlled native UI should name its exact loopback connect source, keep a sandbox, and explicitly allow the `wails://localhost` ancestor rather than `frame-ancestors *`. [framing probe](<https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/pageframed.go#L15-L32>) documents why wildcard network framing is not sufficient for native. This needs real-engine verification.
8. **hello can probe HTTP UI before navigation:** actual [parent framedCheck](<https://github.com/yetone/magpie/blob/d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf/internal/gui/assets/pluginpages.js#L134-L162>) calls the real framed endpoint when native service is empty. The server makes a bounded fixed loopback GET `/` without Origin. A new fixture must keep root HTML GET harmless, with no auto-start or administrative side effect.

## Safety prerequisites for any later native attempt

- First make the exact pinned Wails dependency available through an authorized existing cache or obtain separate dependency-download approval; no substitute Wails version, patched stock module, stub parent, browser or SDK responder counts.
- Use actual stock `Handler`, SDK and parent assets with ownWindow; any injected test DOM driver should only select/open the real plugin UI and collect token-free messages, not answer SDK requests or fabricate API payloads. Every added Go test remains an overlay outside stock.
- Backend-only admin canary must stay outside served page assets, options, messages and status. Frontend can hold the synthetic 256-bit private control token only. It may be carried in the fragment and then removed; do not log it.
- Fixed exact IPv4 loopback bind, exact Host including test port, no redirects or arbitrary forwarding. Missing/wrong bearer must fail even for no Origin or `Origin: null`. CORS preflight is permission to attempt authentication, never operation authorization; opaque origin is not an identity.
- Keep the existing [control service](<../../../spikes/p0/runtime/control.mjs#L62-L137>) unchanged: it authenticates before business operations, accepts only absent/null Origin, and optionally grants narrow opaque-origin CORS. If native reports a different Origin, explore that only in a separately labeled exact-origin fixture; do not silently erase/translate Origin or open this shared control channel.
- Initial page and root framing-probe GETs may warm Bun/listeners but must report stopped/starts=0. Only an explicit owned test action may invoke fake start/stop. Verify true request Origin, source iframe, auth failures and zero-start state from independent backend logs as well as DOM evidence.
- End hosts/process trees/listeners and use runAppKit's unique process name and temporary CF/WebKit homes. Do not inspect/control user applications or bypass permission refusals.

## Initial offline files and validation scope (historical)

In the initial offline round, only this new spike directory was authored. No global documentation, existing page-bootstrap/runtime, stock source, module file, or product file was edited. No new Go fixture was created after that prerequisite failure, so that round provided no Go overlay, gofmt target, native test assertion, Bun initialization, or full-chain success. The offline gate failed closed while the required cache was absent. These statements describe the preserved initial result, not the later approved follow-up above.

Initial-round validation: `bash -n spikes/p0/native-bootstrap/gate.sh` and `git diff --check` returned 0. No Go file was added then (`gofmt` not applicable). All three initial background gate jobs were collected; no service, test child, native window, or Bun process was started by them. The directory was frozen at that handoff and reopened only after the new explicit authorization.
