# P0: real admin-handler account-proxy save semantics

Status: **P0-A six plus P0-B four top-level probes passed against the complete
fixed-commit fixture (26 leaf cases total)**; both selections have also passed
three consecutive repetitions in one process.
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
- The P0-A selected editor form is intentionally fixture-specific and built from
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
Only the two new test files are overlaid; no upstream code or module file is
edited. The runner now selects `^TestP0Proxy(Binding|DTO)`; the six-probe results
below are historical P0-A runs, and the separate P0-B section records the
expanded selection.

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

## P0-B: public-DTO-only editor reconstruction, 2026-12-14

Component spike only, implemented in `p0_proxy_dto_test.go`. Unlike P0-A's
fixture-derived form, `p0ProxyDTOForm` accepts only a separately decoded formal
GET `/providers` DTO, an identifier from that DTO, and the replacement proxy.
No `Stored`, `Find`, credential export or configuration read feeds that form.
Internal reads are restricted to fixture setup and assertions. All native
model catalogs and custom live lists used here are synthetic files under the
same test-owned temporary HOME; no vendor list is fetched.

### Existing narrow-operation audit

At this SHA, the formal `adminRoutes` and `adminProviderActions` do not expose
a generic settings/config route or a provider account-proxy-only setter.
The `keys` and `login` action handlers also have neither an account-proxy input
nor a proxy mutation branch. The tests verify 404 for `/provider/settings`,
`/provider/proxy`, `/provider/accountproxy`, `/provider/accountproxies`,
`/keys/proxy`, `/login/proxy` and `/settings`, without changing persisted
provider state. A real whitelisted `/provider/name` call with its proper
`model`/`modelName` fields ignores the unrelated `accountProxies` field; it
changes model display names, not provider proxy bindings.

The whitelist's `/signin` request **does** accept `Proxy`, but starts a sign-in
workflow rather than updating an arbitrary existing account independently.
It is not exercised here. The result is **no existing narrow safe setter found
in the audited handlers**, not a claim that every conceivable formal API
sequence is impossible.

The alternate read-path audit found **no supported, secret-free raw provider
edit metadata endpoint returning saved Models/PickedFrom/provenance** in the
reviewed whitelist handlers:

- GET `/providers` exposes `chosen = p.PicksOf(avail)`, not raw `p.Models`.
- POST `/provider/keylisted` returns account/key catalog models, not raw picks;
  `/provider/list` returns a typed model list. `/provider/models` may refresh
  and mutate list state, but its provider result is again `providerJSON`.
- The other whitelisted GETs are sign-in status, login usage, gateway-key
  model/account references, allowance windows, MCP tools, account groups and
  routing groups; their reviewed response shapes do not supply this metadata.
- No credential export or actual token was read to compensate. Potentially
  networked usage/model refresh operations were inspected as source, not run.

### Positive cases and correction of the initial hypothesis

The explicit named-field form uses public `chosen`, not `models[].on`, plus
`noModels`, `bestInFamily`, `freeOnly`, endpoint URLs, name, headers, fallback,
unlisted and the **complete** public `accountProxies` map. Omitted unrelated
fields rely on the existing handler's preservation behavior; this is a bounded
fixture policy, not an exhaustive provider schema adapter.

All **12 cases** (Codex / Claude / custom × automatic / select-none / explicit
listed model / unknown model) preserve every seeded persisted field except
the intended target proxy, and verify the complete map through formal GET.
In particular, `Models=nil` automatic mode remains automatic; select-none
retains its separate `NoModels=true` meaning; unknown IDs are not dropped.

**The proposed automatic-vs-explicit-all full-DTO collision does not hold.**
The model display rows are identical in the custom two-model fixture, but
public `chosen=[]` versus `chosen=[A,B]` distinguishes these states. A dedicated
positive probe checks this. An adapter that only copies On rows ignores this
available information and unnecessarily turns automatic mode into picks.
Also, explicit all does **not** simply freeze all future additions:
`withNewlyListed` deliberately adds new models beside all-of-list picks.

### Precise non-invertibility: expanded picks lose provenance

The remaining counterexample is different, and compares the **entire** public
provider DTO without removing, redacting or normalizing any field:

1. A custom provider's old list is `[A]`; the saved user picks are
   `Models=[A]`, `PickedFrom=[A]`.
2. The synthetic current list becomes `[B,A]`. `withNewlyListed` supplies the
   newly listed B, so GET now says `chosen=[B,A]`, while raw Models is still
   `[A]` and raw PickedFrom is still `[A]`.
3. The GET-only form replays that public `chosen` using the target's unchanged
   public proxy value: even this nominal no-op edit saves
   `Models=[B,A]`, `PickedFrom=[B,A]`. All other stored fields are unchanged.
4. **The complete GET provider DTO before and after is identical**, including
   chosen, models and all other fields. A single stateless GET snapshot cannot
   distinguish the two saved raw states.
5. B then disappears from the synthetic list. In the original raw-pick state
   B ceases to be exposed; in the materialized state B remains an explicit
   custom-model pick and is still exposed. The test checks this observable
   behavior, not merely a difference in serialized storage.

Thus `chosen` resolves basic automatic/all selection, but does not encode the
raw-vs-auto-added provenance or saved PickedFrom baseline. The tested
GET-providers → provider/save reconstruction can silently materialize picks
and change later list-removal semantics. This proves a concrete lossless
reconstruction limitation for that path, **not an absolute impossibility
result for all formal APIs, future schemas, or user-confirmed editing modes**.
The source audit above found no current supported metadata-read alternative;
the earlier cross-client lost-update/CAS limitation also remains unchanged.

### Execution evidence

| Selection | Result | Package runtime | Local evidence |
| --- | --- | --- | --- |
| Expanded default runner, readonly | exit 0; **10 top-level / 26 leaf cases** PASS (P0-A 6/11 + P0-B 4/15) | 5.459s | `runtime/p0-admin-api-dto-revised.log` |
| `bash spikes/p0/admin-api/run.sh -run '^TestP0ProxyDTO' -count=3` | exit 0; all 15 P0-B leaf cases PASS on each of three same-process repetitions | 9.456s | `runtime/p0-admin-api-dto-repeat.log` |

The initial P0-B run exited 1 (4.948s), retained locally as
`runtime/p0-admin-api-dto-initial.log`. It exposed an incorrect test hypothesis
(full automatic/all DTO collision, disproved by `chosen`), missing synthetic
native catalogs, and the probe's wrong `/provider/name` input shape. Those
fixture/policy errors were corrected; they are **not upstream build or API
defects**. The corrected test explicitly retains the positive `chosen`
distinction, rather than silently redefining the failed hypothesis as proven.

Additional source anchors at the same fixed SHA:

- `internal/gui/admin.go:39–57,77–83,159–177`: whitelist and sign-in Proxy.
- `internal/gui/providers.go:490,1297,1343–1345`: chosen field and computation.
- `internal/gui/providers.go:3687–3692,3724–3729`: model-name and keylisted.
- `internal/gui/providers.go:4193–4242,4292–4299`: list/models result shapes.
- `internal/gui/providers.go:4328–4391,4460–4562`: login/key action handlers.
- `internal/gui/caller_keys.go:81–114,270–297,364–372` and
  `internal/gui/groups.go:26–77,762–764`: other reviewed GET response shapes.
- `internal/provider/models.go:2110–2199,2311–2404`: exposure, expanded picks,
  all-of-list additions, and original baseline semantics.

No production adapter, extra API endpoint, upstream patch, actual profile
change or real credential/network test is included in P0-B.
