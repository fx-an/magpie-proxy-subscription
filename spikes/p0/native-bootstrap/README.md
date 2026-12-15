# P0 native bootstrap: capability gate blocked, not a native-chain pass

**2026-12-15 · throwaway isolation spike only. No product implementation.**

## Result

The requested real WKWebView/Wails experiment could not reach compilation with the allowed cached dependencies. The exact stock module dependency `github.com/wailsapp/wails/v3 v3.0.0-beta.24` is not present as source or a zip in the designated Go module cache. Its cache directory contains only `.mod`, `list`, and `.lock`. A workspace-wide path search found no alternate Wails module source. No dependencies were downloaded, no Xcode was installed, no real Magpie application was launched, and no browser was substituted for WKWebView.

The first native capability gate failed in **0.38 seconds, exit 1**, during dependency setup, before the stock test binary, AppKit window, parent bridge, or Bun fixture ran. This is **not** evidence of a WebKit navigation/CSP failure or success. The requested no-key rejection, correct-key status, zero fake-core starts on open, and optional explicit in-frame start/stop remain **unmeasured on native**.

The final isolated-script rerun reproduced the same missing-Wails setup failure in **0.34 seconds, exit 1**. One intermediate runner error (`GOSUMDB=off` blocked cached toolchain verification at `go version`) was corrected by removing that runner setting; it is not attributed to Wails/WebKit. No package or toolchain installation was attempted as a remedy.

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

## Static audit: actual intended source path, not execution evidence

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

## Files and validation scope

Only this new spike directory was authored. No global documentation, existing page-bootstrap/runtime, stock source, module file, or product file was edited. No new Go fixture was created after the prerequisite failure, so no Go overlay, gofmt target, native test assertion, Bun initialization, or full-chain success exists to claim. The checked-in gate intentionally fails closed while the required cache is absent. Bash syntax, whitespace diff checks, source hashes and job collection are recorded in the handoff; full suite, native linking/runtime, CUA, real credentials, subscriptions and real core were not run.

Validation: `bash -n spikes/p0/native-bootstrap/gate.sh` and `git diff --check` returned 0. No Go file was added (`gofmt` not applicable). All three background gate jobs were collected; no service, test child, native window, or Bun process was started by them. This directory is frozen for parent review; no commit was made.
