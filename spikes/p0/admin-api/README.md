# P0: real admin-handler account-proxy save semantics

Status: **six probes passed against the complete fixed-commit fixture**;
the same selection also passed three consecutive repetitions in one process.
These are throwaway tests, not a production plugin, generic provider adapter,
or compatibility promise. Several passing probes demonstrate UNSAFE API
boundaries, not safe product behavior.

Reference: Magpie `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`.

## Isolation and scope

- `p0_proxy_binding_test.go` is package `gui`, overlaid as a new test file
  under the read-only upstream checkout. No upstream source file is changed.
- Calls upstream `adminDo` → `serveAdmin` → the real provider handlers.
  Does **not** test the outer HTTP listener, gateway admin-key authorization,
  origin checks, plugin page bridge, OAuth login, or a real AI request.
- Upstream `internal/gui/fx_main_test.go` calls `testenv.RunIn` and
  `testenv.Offline`; each fixture also calls existing `sandboxHome(t)`,
  sets `MAGPIE_NO_KEYCHAIN=1`, and verifies the offline dial guard before
  exposing synthetic accounts. No actual agent executable is on PATH.
- All Codex/Claude credentials and API keys are generated fixture data.
  Two synthetic native accounts per type, three synthetic API keys (one
  disabled), all fixture providers disabled; no real credentials, subscriptions,
  real product instance, listening HTTP server, or external request is needed.
- Only complete synthetic secret values are checked for leakage; this is not
  a proof that every secret-bearing field in every provider type is redacted.
- The selected editor form is intentionally fixture-specific and built from
  test-owned stored values, not blindly from the GET display DTO. It is not
  sufficient justification for implementing a universal production adapter.
  In particular, the test does not prove that all necessary edit fields can
  be losslessly reconstructed from the public GET DTO alone: its `models`
  field is a display array, not the saved string-array form, for example.

## Verified cases

1. GET `/providers`: Codex and Claude `account.logins[].user` identifiers,
   API-key `keyList[].id` including disabled keys; no full canary secrets.
2. Minimal `{id,accountProxies}` for a custom API-key provider: HTTP 400,
   no mutation because the payload has no endpoint.
3. Minimal payload for a native subscription: HTTP 200 but omitted
   models/fallback/unlisted values are cleared, and sibling proxy omitted
   from the map is lost. **Unsafe boundary**, not desirable behavior.
4. Explicit, limited editor form plus complete current map: change one
    binding and compare every stored provider field. This covers fixture
    model picks, name (custom provider), routes, disabled state, endpoint URLs,
    keys/key labels/key-disabled state, headers and sibling proxies. The final
    integrated probe also reads the complete expected map back through formal
    GET `/providers`, not only through the internal fixture inspector.
5. Omitted `accountProxies` retains the existing map; explicit `{}` clears it,
   using the same fixture-specific form and whole-persisted-field comparison.
6. Deterministic stale-client interleaving: both clients read the same
   snapshot; A changes key 1; B changes key 2 using its stale whole map.
   Both saves return 200; B reverts A's change. This documents lack of CAS
   for this API use, not a guarantee that a production plugin can save safely.

## Run in the prepared workspace toolchain

From the plugin repository root, after root has prepared the complete source
fixture and workspace toolchain:

```sh
bash spikes/p0/admin-api/run.sh
```

The runner defaults to `.cache/upstream-d4ac6cbf`; an independently prepared
source-complete fixture can be selected with `P0_MAGPIE_SOURCE`. It checks for
the four local replacement modules, creates an absolute overlay **at runtime**
under `runtime/p0-admin-api-overlay.json`, and sets workspace-local GOPATH,
GOCACHE and GOTMPDIR plus Go 1.26.8, `CGO_ENABLED=0`, `GOWORK=off`,
`-mod=readonly`, `-tags nogui`. The final integration rerun passed with readonly
enabled and the public-GET readback assertion included.
There is no machine-specific overlay file in the checked-in probe directory.
Only the new test file is overlaid; no upstream code or module file is edited.

The Go toolchain may need dependencies downloaded before compilation; that
is separate from the fixture tests, whose public-network dialing is refused.
This runner selects only its own probes; the separate
[upstream-check script](../run-upstream-checks.sh) selects independent host,
gateway and page guards. Neither launches a user's actual product profile.

### Successful execution, 2026-12-14

Complete source fixture: `.cache/upstream-d4ac6cbf`. Root verified all 14,948
archive entries and the gzip CRC; official fixed-commit archive SHA-256:
`26d762f18e75280640f3a8943781d26a889d15b58266030ca0be2794d39108a3`.

| Selection | Result | Package runtime | Workspace evidence |
| --- | --- | --- | --- |
| `bash spikes/p0/admin-api/run.sh` | exit 0; 6 top-level probes / 11 leaf cases PASS | 2.550s | `runtime/p0-admin-api-complete-source.log` |
| `bash spikes/p0/admin-api/run.sh -count=3` | exit 0; the same 11 cases PASS on each repetition | 5.371s | `runtime/p0-admin-api-repeat.log` |
| Final integration rerun, readonly + public-GET readback | exit 0; 6 top-level probes / 11 leaf cases PASS | 3.427s | recorded in the [P0 report](../../../docs/p0-verification.md) |

Relevant output (the full logs are local runtime artifacts, not published
plugin assets):

```text
testenv: a test asked 192.0.2.1:443, refused: tests stay off the network
--- PASS: TestP0ProxyBindingListIdentifiersWithoutSecrets
--- PASS: TestP0ProxyBindingMinimalAPIKeySaveRejectedWithoutMutation
UNSAFE: 200 accepted; omitted models/fallback/unlisted were cleared; sibling proxy was replaced
--- PASS: TestP0ProxyBindingMinimalSubscriptionSaveIsNotSafePatch
--- PASS: TestP0ProxyBindingExplicitFixtureFormPreservesStoredFields
--- PASS: TestP0ProxyBindingMapOmissionKeepsAndEmptyMapClears
UNSAFE: two successful writes; client B's stale map reverted client A's different-account change
--- PASS: TestP0ProxyBindingStaleClientsLoseUpdateBoundary
PASS
```

The custom provider's exact tested rejection was `a provider needs a base URL`.
The explicit-form cases compared all persisted fields before/after (including
all three raw fixture keys and disabled-key metadata) and only allowed the
expected proxy-map change. This proves a bounded single-writer fixture case,
not arbitrary production DTO reconstruction or cross-client atomicity.

### Earlier failed setup attempt, 2026-12-14 (superseded)

The equivalent `go test -tags nogui -overlay ... ./internal/gui
-run '^TestP0ProxyBinding' -count=1 -v -timeout=3m` command was first run with
the prepared Go 1.26.8 workspace toolchain against the original local snapshot.
The first attempt completed with exit 1, package
`[setup failed]`; the tests were not compiled or executed. Dependency
downloads began successfully, but the read-only source snapshot does not
contain the local replacement modules required by its own module file:

```text
gopkg.in/yaml.v3@v3.0.1: replacement directory ./third_party/yaml.v3 does not exist
github.com/asaskevich/govalidator@v0.0.0-20230301143203-a9d515a09cc2: replacement directory ./third_party/govalidator does not exist
github.com/santhosh-tekuri/jsonschema/v6@v6.0.3: replacement directory ./third_party/jsonschema does not exist
```

The same module file also replaces `github.com/atotto/clipboard` with
`./third_party/clipboard`; no `third_party/**/go.mod` is present in this local
snapshot. The parent agent subsequently checked the fixed-commit GitHub tree:
all four replacement modules exist upstream, and the locally downloaded
archive is truncated (`EOFError` when verified). This is a local source-fixture
problem, **not evidence that upstream fails to build**. The source snapshot
was not edited to repair this. Root supplied the complete fixed-commit fixture
for the successful runs above; no ordinary-upstream dependency substitutions
or module-file edits were used.

## Source boundaries

- `internal/gui/admin.go:18–83`: management API whitelist and mapped handlers.
- `internal/gui/admin_test.go:13–18`: actual `adminDo` helper.
- `internal/gui/providers.go:3344–3347`: omitted proxy map keeps old value;
  provided map is not per-entry PATCH.
- `internal/gui/providers.go:3431–3472`: preservation of keys/routing/off state.
- `internal/provider/provider.go:1733–1805`: subscription settings save versus
  custom-provider endpoint requirement.
- `internal/provider/provider.go:1475–1539`: allowed subscription settings.
- `internal/gui/fx_main_test.go:16–58`: suite HOME/tool/network isolation.

No production save path should be approved merely because the fixture
preservation case passes. Cross-client edits are not serialized by a plugin's
own mutex, and read-before-write/readback cannot create atomic CAS.
