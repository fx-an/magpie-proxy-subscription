# P0: real admin-handler account-proxy save semantics

**Current selection: 45 top-level probes and 211 leaf cases against the complete fixed-commit fixture.**
P0-G adds four top-level probes and 23 leaf cases to A–E. The Gemini-specific
qualification adds one top-level probe and four leaf cases. The independent
KeyID and plugin-login qualifications each add one top-level probe and eight
leaf cases. The isolated-Claude dual-login qualification adds one top-level
probe and one leaf case. Copilot adds five top-level probes and five leaf
cases. ChatGPT API adds three top-level probes and five leaf cases. See the
[account matrix](../../../docs/all-account-types-audit.md) for scope and limitations.
The P0-D and P0-E sections record their separate scoped policies and execution evidence;
the earlier P0-C results and conservative predicate retain their historical meaning.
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
- All credentials are generated fixture data. P0-A disables fixture providers.
  P0-G enables the provider under test inside the offline sandbox. It includes
  Gemini logins and a cached mixed plugin declaration. The fixtures need no
  real credentials, subscriptions, running Magpie installation or external traffic.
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
in a unique temporary file under `runtime/` (removed on exit), and sets workspace-local GOPATH,
GOCACHE and GOTMPDIR plus Go 1.26.8, `CGO_ENABLED=0`, `GOWORK=off`,
`-mod=readonly`, `-tags nogui`. The final integration rerun passed with readonly
enabled and the public-GET readback assertion included.
There is no machine-specific overlay file in the checked-in probe directory.
The default suite overlays twelve test files. The [P0-H runner](../write-lock/README.md)
adds a thirteenth for the Bun writer tests. Existing upstream files are never replaced.
The runner selects `^TestP0Proxy(Binding|DTO|Guard|Scope|Gemini|Key|KeyPlans|Plugin|Isolated|Copilot|ChatGPTAPI|Cycle)`;
the six-probe results below are historical P0-A runs, and the separate P0-B
section records the expanded selection.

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

## P0-C: narrow candidate, fail-closed states and whole-path limits

This follows the chosen original-Magpie direction in the project findings:
**a feasibility experiment only**, not a released support predicate or a
production adapter. `p0_proxy_guard_test.go` is the third overlay file. All
configuration, account metadata, credentials, model lists and Claude Code
settings below belong to isolated synthetic fixtures. No actual profile,
vendor login, real CLI, credential export, network request or replacement API
is involved. Runtime artifacts remain outside published plugin assets.

### What empty chosen proves, and what it does not

For the effective native provider at this pinned SHA:

1. `providerInfoWith` sets public chosen to `p.PicksOf(avail)` and normalizes
   a nil result to JSON `[]` (`providers.go:1297,1343–1345`).
2. `PicksOf` returns raw Models directly when its length is zero; otherwise
   `withNewlyListed` either returns those picks or prepends additions. It does
   not delete all raw picks (`models.go:2324–2404`). Account settings carry
   saved Models into the effective native provider (`provider.go:1476–1477`).
3. Therefore a present, correctly typed empty chosen array establishes
   `len(Models)==0` for that effective native provider. Eight fixture controls
   cover nil/empty/raw unknown/raw multiple picks across Codex and Claude;
   display-model On flags are not substituted for chosen.

This is **not** a proof of default automatic policy, canonical stored bytes,
absence of hidden state, unambiguous duplicate stored IDs, stable account
identity, or any real traffic route. `noModels`, `bestInFamily` and `freeOnly`
need separate checks; neither missing nor null may silently mean false.

### Candidate and actual no-save guards

The throwaway candidate strictly decodes the fixed SHA's public `providerJSON`
schema with unknown-field rejection. This is deliberately version-bound;
the Go DTO type is a public-schema validator, not a source of hidden values.
The form itself uses decoded GET values only, never Stored/Find/config data.

Its narrow prerequisites are:

- ID is Codex or Claude; preset empty; account agent equals ID; no move,
  plugin builtin marker or WSL account wrapper.
- chosen exists and is an actual empty JSON array; the three model-policy
  booleans exist with the exact JSON value false.
- Native compaction is not enabled where public carriesCompaction is false.
- Target exists among current public logins; ambiguous normalized duplicate
  users, wrong-agent logins, setup-token/access-only/paused/lapsed logins are
  rejected. Account-proxy map must be an object whose keys are current known
  canonical identities.
- Unknown public settings, unknown nested settings and wrong schema types
  are refused, rather than stripped to a smaller schema.

The map prerequisite is intentionally restrictive: the fixed DTO marks
accountProxies `omitempty` (`providers.go:345`), so an empty/nil proxy map is
normally absent from GET and this candidate rejects it. All positive binding
fixtures already have two existing proxy bindings. **First-time binding from
an unconfigured account/provider is not demonstrated or admitted.** Any orphan
proxy key absent from current public logins rejects the whole provider, even
when that key is not the intended target. This experiment does not repair,
drop or reinterpret such entries to gain eligibility.

The 19 refusal cases count calls that actually reach `adminDo` for
`POST /provider/save`: **all count zero**, with provider storage unchanged.
Select-none, best-in-family and free-only refusal controls use real saved
synthetic settings, not just invented display values. Unsupported Claude
native compaction has a separate actual persisted-seed refusal control.

The latter was discovered during this experiment: `provider.Save` can store
Claude `nativeCompaction=true`, but GUI save rejects it because Claude cannot
carry it (`providers.go:3516–3520`). The test verifies it really persisted,
then the candidate refuses before any save. The positive rich Claude fixture
does not secretly erase that setting: it excludes this explicitly unsupported
value, while Codex's positive fixture retains it enabled.

### Canonical fixture preservation and list evolution

Codex and Claude each have default and richly configured fixtures. The rich
seed covers the four previously omitted scalars (pinUpstream, unredacted,
countFree and billing), routing/affinity/sink, provider Off, login retention
and switching settings, context/family, tools/socket/compaction where supported,
queue/concurrency/RPM/session/image limits, rest and timeout controls, price
rate, extra body and canonical request/reply header names, hidden media models,
account-model restrictions and their hidden Seen/All maps, account names,
account caps and fractional permille values, per-window caps/amounts,
account concurrency/weights and agent-account selection.

Every intentionally seeded setting is compared with its requested value
**after the seed save**. A setting normalized away is not counted as coverage.
Every persisted Provider field is then compared across the tested proxy edit,
allowing only the exact target proxy delta. The form explicitly copies the
four scalar settings from GET. It does not reconstruct internal cap maps
from public floats: the GUI keeps those old maps itself.

All four canonical setting-preservation controls pass. Their catalog is then
actually changed from `[A,B]` to `[B,C]` (checked to have removed A and added
C), and model exposure is compared between edited and original configurations
against the same changed catalog. The comparison passes. This is bounded
evidence for these canonical states, not every combination or historical
representation of native settings.

### Hidden raw counterexamples remain in the tests

Both native providers also have negative fixtures with empty raw Models and
default public flags, but raw-seeded nonempty PickedFrom or a native Headers
map. Their complete formal provider GET is equal to the clean fixture's GET.
After the candidate's write, the seeded field is lost; all other persisted
fields are compared, allowing only that documented loss and the intended
proxy change. The negative assertions pass: **empty chosen alone is not an
unconditional persisted-state-preservation certificate**.

Source and provenance qualification matter:

- `listedWith` returns nil whenever Models is empty (`provider.go:2022–2025`).
  An ordinary canonical Save already enforces that invariant. Native fetch
  returns through the native account path rather than the generic
  dropGonePicks path; this spike has **not** proved that native UI operations
  naturally produce empty Models plus nonempty PickedFrom.
- Native accountSettings does not retain ordinary Headers. Passing Headers
  to a normal native seed Save would already drop it. This negative fixture
  intentionally injects a legacy/manual raw persisted field and verifies its
  actual presence before the tested edit.
- Thus these tests show public inability to exclude legacy/manual/imported
  or noncanonical representations. They do **not** prove normal native UI
  configurations necessarily fail, or that all possible original-Magpie API
  strategies are impossible. Non-nil empty representations, unknown raw fields,
  duplicate persisted IDs and other historical file layouts are not promised
  byte-for-byte preservation by this experiment.

Canonical provenance is an assumption of the positive result, not something
this public candidate can fully verify. It is not silently used as production
admission evidence.

### Identity scope

The binding key is lower+trim of the **complete** public Login.User, not an
email extracted from it, a display alias, nor hidden savedLogin.ID. The actual
GET-backed normalization control reaches exactly one real save; absent,
truncated and stable-ID-shaped targets reach zero. A separate pure public-DTO
identity control retains different workspace suffixes on the same email and
proves its synthetic review cannot bypass the fresh real-GET comparison.

That workspace control is explicitly not a proof of authenticated multi-seat
discovery. An initial fake remembered-login fixture reused auth for arbitrary
workspace labels; upstream did not expose those as the assumed distinct
identities. It was corrected into a schema/key unit check and a no-write
boundary, not relabeled as real workspace support. Hidden alternate HOME,
stand-in and unnamed identities, public-name changes and real Codex/Claude
CLI ownership remain outside the demonstrated guarantee.

### Transaction states: no retries, rollback or CAS claim

The experiment validates a reviewed DTO, obtains another actual formal GET,
and requires equality of the **whole public provider snapshot** before save.
Different public state produces conflict and zero guard save calls. Every
dispatched attempt uses at most one guard save call; there is no retry or
automatic compensating write.

After dispatch, HTTP failure, response loss, synthetic post-read failure or
unexpected public drift produce **unknown**, not a false assertion that no
write happened. The response-loss fixture actually commits through the real
handler and then loses its response. An observed result only means the public
postcondition matched, not hidden-state preservation or real exit verification.

A deterministic external writer between precheck and save still loses its
sibling-account update; the final public snapshot matches the guard's stale
expected map. Tests count one external save plus one guard save. This proves
the checks do **not** supply CAS or serialize unrelated clients.

Claude supplies another important limit: changing the proxy can legitimately
change the public `egress` result. Its value comes from all current Claude
proxies, egress's cached results and policy, not just the changed map entry.
The current conservative postcondition predicts only the proxy-map delta,
so both otherwise-preserved Claude fixtures return unknown. **This is an
insufficient current postcondition, not an architecture-level proof Claude is
unsupportable.** The test does not delete/ignore the whole egress object to
make it pass. A future explicitly scoped health-vs-persistence policy would
need its own design and evidence; even isolated Claude still has egress.

### Claude Code files are a separate observable side effect

After storing Claude, Save calls syncClaudeProxyEnvNow. Four actual-handler
fixtures check the sandbox settings file and ownership record, not merely
provider JSON:

| Existing state / requested proxy | Observed result after save 200 |
| --- | --- |
| Magpie-managed HTTP env | Both HTTP proxy env keys and ownership record follow the active account's proxy; loopback NO_PROXY is added; unrelated settings/env remain |
| User-owned proxy env | User env is not overwritten and gains no Magpie ownership record, although provider proxy map is saved |
| SOCKS request | Provider map saves SOCKS, but Claude Code HTTP env does not receive SOCKS; owned HTTP proxy keys/record are removed |
| Invalid settings JSON | Provider map saves; settings and ownership record stay unchanged; sync failure is only logged |

Therefore save 200 plus provider readback does not establish Claude Code's
native-session route, and provider settings plus client files are not an
atomic transaction. Source also skips this sync for existing isolated Claude;
that branch is not claimed as a new product support mode here. Concurrent
isolation changes still lack CAS, and no real client request is sent.

### Execution evidence and reproducibility

The completed P0-C-only run passes **8 top-level / 47 leaf cases**, exit 0,
package runtime **12.103s**, recorded locally in
`runtime/p0-admin-api-guard-final.log`. The full combined selection was then
repeated three times in one process: **18 top-level / 73 leaf cases per
repetition, all PASS**, exit 0, **46.655s**, recorded in
`runtime/p0-admin-api-guard-combined-repeat.log`. The expanded runner now includes
the guard overlay and selects `^TestP0Proxy(Binding|DTO|Guard)` with the same
readonly module/toolchain/network isolation settings.

Root integration corrected the future-list control to clone the original proxy
map before editing and restore that map, not an empty map, for comparison. The
final corrected A+B+C selection passed `-count=3` again: **18 top-level / 73 leaf
per repetition, exit 0, 53.851s**, in the ignored root integration log. The case
count and admitted candidate states did not change.

Initial diagnostic runs are retained as runtime artifacts. Failures exposed
an incorrect MaxImages seed shape, noncanonical header-name expectations,
the relocated synthetic Claude profile path, the unsupported compaction value,
an invalid fake-workspace identity assumption, and legitimate public egress
drift. These fixture and candidate-policy corrections are not reported as
upstream regressions. Negative hidden-state, Claude side-effect and non-CAS
assertions remain present rather than being removed to obtain a green run.

There is no new Magpie API, fork, upstream edit, real credential operation,
production adapter or release approval in this result.

## P0-D: documented omission, canonical orphans and non-health readback

This **throwaway-only** follow-up uses `p0_proxy_scope_test.go` and the same
fixed SHA. The owner explicitly chose to allow original Magpie's ordinary
normalization of old records while retaining effective models, limits and other
accounts' proxies. That is not authorization for real-account writes, Claude
client synchronization, a production adapter, a fork or a new API. All tested
accounts, client files and credentials remain synthetic under the existing
temporary HOME / CLAUDE_CONFIG_DIR / NO_KEYCHAIN and offline guard. No vendor
lookup or real CLI is used; dependencies were not installed.

The independent D candidate does **not** modify `p0ProxyGuardCandidate`, the
P0-C predicate, or any C negative assertion. Its form is still built only from
formal GET `/providers` bytes through the explicit DTO form; internal Stored
reads only seed and inspect fixtures. This is not a product support whitelist.

### Narrow changes from C

1. At this SHA, `providerJSON.accountProxies` is `omitempty`, and providerInfo
   directly copies the effective provider map. A missing field therefore means
   the known schema's empty/nil map. D defaults **only documented omission** to
   nil; explicit null, non-objects, non-string/null values and unknown schema
   fields (including nested egress fields) reject before save.
2. Canonical non-target proxy entries need not match current logins. The
   complete map is copied, including orphan keys and complete workspace-like
   suffixes. They are neither dropped nor repaired. A target must still be a
   unique current real public login, keyed by lower+trim of its **full** User;
   an orphan itself is never eligible as a target. C's native identity,
   explicit default model-mode and ambiguous/unsupported-login refusals remain.
3. D's pre/post comparison is an exact **non-egress public snapshot check**,
   not a claim that every remaining public field is persisted configuration.
   Only the audited top-level `egress` field is excluded, and its input still
   passes the strict pinned schema. No model rows, login metadata, capability
   flags, policy fields, limits or other dynamic metadata are filtered.

The result is named **`config-observed/health-unverified`**, never safe, applied,
committed, CLI-success or an atomicity guarantee. It only says that the public
non-egress post-read equals the reviewed snapshot plus the exact requested map
delta. Health, network egress and native-client route remain unverified.

### Why egress is not a persisted-setting readback

The source path `providers.go:1391–1395` obtains
`egress.Worst(provider.ClaudeProxies())`. `proxy.go:98–120` derives choices from
current logins and account/provider proxies. `egress.go:107–153` reads the
in-memory cache, rejudges with the current global ClaudeWaysOut policy and
returns unknown for a missing cache entry. That GET observation does not save a
Provider or itself perform a network lookup. The cache's network-population
path is separately `egress.go:155–176,205–234`; these probes never call it.
Thus cache/network/policy observations cannot be predicted solely from the old
provider DTO. D does not promise that excluding them proves health.

The real-handler Claude control actually changes public egress.Via while both
health states remain unknown, and separately compares **every persisted
Provider field**, allowing only the target proxy change. It is not a fabricated
raw public DTO used as an integration result. Ordinary original-Magpie Claude
saves may still synchronize synthetic client files as C established; this
separation neither authorizes real client-file writes nor proves sync success.

### Cases and retained limits

| D probe | Leaf cases | Evidence |
| --- | ---: | --- |
| First binding with actual GET omission | 8 | Codex/Claude × default/rich × nil/empty seed input; normal Save canonicalizes both to stored nil, GET truly omits map, one real handler save, all stored fields compared |
| Canonical orphan preservation | 4 | Both providers × default/rich; two persisted orphan entries and sibling proxy retained, orphan targets rejected with zero saves, only current target changes |
| Noncanonical seed normalization | 2 | Normal Save lower+trims mixed-case/space key and trims URL; Stored and actual GET are already canonical before tested edit, then all stored fields compared |
| Unsupported public-schema/identity/mode inputs | 38 | Every refusal reaches zero real save calls and preserves storage; modified DTOs are explicitly schema-unit inputs, not purported actual GET output |
| Non-egress effective-setting/map drift | 3 | Real external handler changes pinUpstream before check → conflict/0 guard saves; after save pinUpstream or sibling map change → unknown/1 guard save, no retry or rollback |
| Claude egress separation | 1 | Actual Via change, both health states unknown, one save, whole stored Provider oracle |

Noncanonical keys that somehow survive into public GET are conservatively
rejected; the real integration normalization controls do not claim every
historical raw file is normalized or identifiable. C's hidden Headers/PickedFrom
loss witnesses, expanded-pick provenance limitation, Claude side-effect
controls and deterministic TOCTOU lost-update example are unchanged. Accepting
stock normalization is not permission to overwrite effective settings or
another account's map entry. No duplicate raw-ID or complete historical-state
recognition guarantee is inferred from public GET.

All D attempts dispatch at most one guard save. A precheck discrepancy produces
zero saves; dispatched uncertainty stays unknown. Read-before-write is still
not CAS. No wider transaction/race campaign or retry mechanism is added here.

### D execution evidence, 2026-12-15

| Selection | Result | Package runtime | Local evidence |
| --- | --- | --- | --- |
| `bash spikes/p0/admin-api/run.sh -run '^TestP0ProxyScope'` | exit 0; 6 top-level / 56 leaf cases PASS | 13.648s | `runtime/p0-admin-api-scope-initial.log` |
| `bash spikes/p0/admin-api/run.sh -count=3` | exit 0; 24 top-level / 129 leaf cases per repetition, all three same-process repetitions PASS | 81.578s | `runtime/p0-admin-api-scope-combined-repeat.log` |

The first D build/run passed; there was no initial D compile, setup or assertion
failure to explain. C's earlier failed hypotheses remain documented above and
are not retroactively relabeled. Runner changes only add D's overlay and
selector; GOTOOLCHAIN, module/cache isolation and offline helpers are unchanged.

### Gemini native-login qualification, 2026-12-18

The Gemini test uses a separate candidate that admits only provider ID
`gemini`. It shares D's strict fixed-SHA public `providerJSON` validation and
readback checks. The historical Codex/Claude candidate still admits only those
two IDs, and E still adds its separate existing-Claude isolation requirement.

One synthetic, unique, active Gemini login can be selected while retaining its
pre-existing proxy and the sibling login's proxy. The candidate rejects a
duplicate public identity, any lapsed login in the provider's public login
scope, and a provider with an explicit model pick. Rejected cases dispatch no
save. The accepted case compares the full stored provider and public snapshot
after the real admin handler, excluding only dynamic `egress`, and reports
`config-observed/health-unverified`.

These cases use generated refresh-token canaries, an offline catalog, temporary
HOME and the fixed upstream source. They do not sign in to Google, start the
Gemini CLI, issue an AI request, or verify real proxy traffic. This qualification
is confined to the tested fields and source revision, and does not approve a
production account-save adapter or an account support list.

| Selection | Result | Package runtime | Local evidence |
| --- | --- | --- | --- |
| `bash spikes/p0/admin-api/run.sh -run '^TestP0ProxyGemini'` | 1 top-level probe / 4 leaf cases PASS | 2.443s | `runtime/p0-admin-api-gemini-focused.log` |
| `bash spikes/p0/admin-api/run.sh -count=3 -timeout=6m` | full suite passed three times in one process | 148.678s | `runtime/p0-admin-api-gemini-full-repeat.log` |

### Independent API-key qualification, 2026-12-18

The KeyID candidate uses only identities returned by the fixed source's public
`KeyList`. It rejects malformed or duplicated KeyIDs, a target absent from the
current list, explicit model picks, non-default model policies, and unsupported
provider shapes. The prior Codex, Claude, and Gemini candidate predicates are
unchanged.

Synthetic custom-provider and OpenRouter-preset fixtures cover two enabled keys
and one disabled key. A binding changes only the selected KeyID while preserving
its prior proxy, sibling proxies, provider proxy, and the persisted provider
fields. A disabled Key remains a distinct identity and retains its binding when
enabled. Reordering makes the old preview conflict and permits a fresh preview.
Removing a key prunes only its mapping and invalidates the old identity. Key
rotation moves its prior mapping to the new public KeyID, with the same stale-
preview and fresh-preview checks.

The tests use synthetic credentials, temporary HOME, the upstream offline
network guard, and the fixed source. They do not contact a key vendor, send an
AI request, verify proxy health, or qualify real traffic. In the pinned source,
`Provider.Save` prunes `AccountProxies` entries absent from the current KeyList,
and key replacement moves a mapping to its new KeyID. These results do not
approve production account writes or establish a supported-provider list.

| Selection | Result | Package runtime | Local evidence |
| --- | --- | --- | --- |
| `bash spikes/p0/admin-api/run.sh -run '^TestP0ProxyKey'` | 1 top-level probe / 8 leaf cases PASS | 3.476s | `runtime/p0-admin-api-key-focused.log` |
| `bash spikes/p0/admin-api/run.sh -count=3 -timeout=6m` | 33 top-level probes / 172 leaf cases per repetition, all three pass, no skips | 146.364s | `runtime/p0-admin-api-key-full-repeat.log` |

### Plugin OAuth and API login qualification, 2026-12-18

The test-only plugin candidate uses the formal public login list and requires
the listed plugin provider shape, one unique current public identity per
login, usable non-lapsed logins, default model policy, and a proxy map with no
entries for identities absent from the current public list. OAuth and API
credentials are synthetic. The candidate rejects generic fallback labels,
API-key hint labels, duplicate identities, and generated slot suffixes used
to distinguish duplicate underlying names. Removing one duplicate login does
not transfer its old mapping to the remaining login.

The fixed source derives a displayed `User` in this order from `accountId`,
`metadata.email`, then `email`. The public DTO does not reveal which field
supplied it. A regression fixture proves the complete public provider DTO is
identical when an email moves from `accountId` to `metadata.email`. A unique
metadata email can be bound in the unchanged snapshot, while a later email
change conflicts with the old preview and a fresh preview is refused because
the old proxy-map entry is now stale. This protects the tested transition,
but does not prove that metadata-derived email is a durable identity.

Changing `accountId` likewise conflicts with the reviewed snapshot and leaves
the old map intact. A fresh public identity cannot be bound while the old
identity remains in the map. With distinct current OAuth and API identities,
the real handler preserves the other login's proxy and the stored provider
fields. The stock `plugin.ProxyFor` resolver returns each binding for its
synthetic plugin account handle.

These cases use the fixed Magpie source, test cache declarations, temporary
HOME and the upstream offline-network guard. They do not execute a third-party
plugin, contact an auth provider, issue an AI request, or verify real traffic.
The public identity's source is opaque, so this probe does not establish a
durable identity contract, a production write adapter, or a plugin support
list. Arbitrary plugin network code may also ignore the host's proxy choice.

| Selection | Result | Package runtime | Local evidence |
| --- | --- | --- | --- |
| `bash spikes/p0/admin-api/run.sh -run '^TestP0ProxyPlugin'` | 1 top-level probe / 8 leaf cases PASS | 4.806s | `runtime/p0-admin-api-plugin-focused.log` |
| `bash spikes/p0/admin-api/run.sh -count=3 -timeout=6m` | 34 top-level probes / 180 leaf cases per repetition, all three pass, no skips | 152.591s | `runtime/p0-admin-api-plugin-full-repeat.log` |

### Copilot host-scoped identities and legacy rename, 2026-12-18

The test-only candidate admits only the built-in `copilot` account. It reads
the fixed source's public login names and requires host-qualified enterprise
identities to use the documented `<login>@<name>.ghe.com` shape. GitHub's
`mona`, `mona@a.ghe.com` and `mona@b.ghe.com` remain distinct proxy-map keys.
Malformed host identities are refused, while a mixed-case login with a
canonical lowercase host remains acceptable.

Synthetic provider state covers the upstream lazy rename of a legacy GHE
login saved as `mona`. Listing it changes the public name to
`mona@a.ghe.com`, keeps its stable login ID, and moves its proxy setting.
Sibling settings and canonical orphan entries remain unchanged. When a
GitHub login also uses `mona`, the old unqualified mapping stays with that
GitHub identity and is not transferred to the GHE login. A fresh GHE binding
can then be saved independently. Removing the GHE login makes its reviewed
preview stale, and the candidate dispatches no save.

The handler tests compare all persisted provider fields and verify each
synthetic login resolves to its own proxy. Synthetic tokens, temporary HOME,
the fixed source and the upstream offline-network guard are used. The probe
does not access GitHub or a GitHub Enterprise host, launch Copilot, send an
AI request, or verify real proxy traffic. It does not establish a product
write approval or a supported-account list.

| Selection | Result | Package runtime | Local evidence |
| --- | --- | --- | --- |
| `bash spikes/p0/admin-api/run.sh -run '^TestP0ProxyCopilot' -count=3` | 5 top-level probes / 5 leaf cases per repetition; all three pass, no skips | 5.455s | `runtime/p0-admin-api-copilot-focused-repeat.log` |
| Complete admin-api selection with `-count=3 -timeout=6m` | 40 top-level probes / 186 leaf cases per repetition; all three pass, no skips | 159.803s | `runtime/p0-admin-api-copilot-full-repeat.log` |
| Admin-api selection plus P0-H with `-count=3 -timeout=6m` | 42 top-level probes / 196 leaf cases per repetition; all three pass, no skips | 173.957s | `runtime/p0-h-copilot-combined-repeat.log` |

### ChatGPT API registrations sharing an email, 2026-12-18

The synthetic ChatGPT API fixture has two registrations with the same email
and subject but distinct client IDs, access tokens, and refresh tokens. The
stock account listing assigns distinct public login names, including a
numbered suffix for the second registration. The test checks the mapping
against the isolated synthetic login store and verifies the formal provider
DTO does not expose registration client IDs.

Through the real provider handler, one registration is bound independently.
The full stored provider, the sibling registration's proxy, a canonical
orphan map entry, and all synthetic login records remain unchanged. The
stock `ProxyOfLogin` resolves each registration to its expected proxy.
Removing a registration makes its reviewed preview stale. Duplicate public
identities, a lapsed login, and explicit model selection are rejected before
save, each with zero save attempts.

The fixture uses synthetic credentials, a temporary HOME, the fixed source,
and the offline-network guard. It does not sign in to ChatGPT, contact
OpenAI, send a model request, or verify live proxy traffic. Results cover
only configuration behavior for this fixed source and synthetic state. They
do not grant write approval for real accounts or establish a support list.

| Selection | Result | Package runtime | Local evidence |
| --- | --- | --- | --- |
| `bash spikes/p0/admin-api/run.sh -run '^TestP0ProxyChatGPTAPI' -count=3` | 3 top-level probes / 5 leaf cases per repetition; all three pass, no skips | 3.194s | `runtime/p0-admin-api-chatgpt-focused-repeat.log` |
| Admin-api selection plus P0-H with `-count=3 -timeout=6m` | 45 top-level probes / 201 leaf cases per repetition; all three pass, no skips | 182.172s | `runtime/p0-h-chatgpt-combined-repeat.log` |

### Ten KeyPlans presets, 2026-12-18

The test-only candidate exercises every fixed-source preset marked
`KeyPlans`. Each synthetic provider has a primary key assigned to its first
plan region and a second key assigned to the next region. The public DTO
identifies both keys only by their five-byte public KeyID fingerprints.

Saving a proxy change for the second KeyID preserves the primary
`Provider.KeyPlan`, the second key's `KeyAccount.Plan`, both key identities,
and the sibling proxy. The target proxy changes only for the selected KeyID.
The plan pairs observed in the fixed source are `zhipu api/coding`, `zai
api/coding`, `stepfun plan/api`, `stepfun-cn plan/api`, `xiaomi
plan-cn/plan-sgp`, `baidu-qianfan personal/team`, `tencent-cloud plan/cn`,
`huaweicloud plan/api`, `volcengine coding/agent`, and `siliconflow cn/intl`.

This qualification shows that the current handler keeps plan metadata already
stored in the provider while applying a KeyID proxy edit. The public DTO does
not provide a complete editor form for per-key plan metadata, so this is not
evidence that a new provider can be reconstructed from the DTO alone.
The fixtures use synthetic keys, a temporary HOME, the fixed source, and the
offline-network guard. No vendor endpoint or model request is contacted.

| Selection | Result | Package runtime | Local evidence |
| --- | --- | --- | --- |
| `bash spikes/p0/admin-api/run.sh -run '^TestP0ProxyKeyPlans' -count=3` | 3 top-level probes / 30 leaf cases per repetition; all three pass, no skips | 32.980s | `runtime/p0-admin-api-key-plans-rotation-fixed-d4ac6cb-repeat-current.log` |
| Admin-api selection plus P0-H with `-count=3 -timeout=6m` | 48 top-level probes / 231 leaf cases per repetition; all three pass, no skips | 205.894s | `runtime/p0-h-key-plans-rotation-regression-current.log` |

### Cross-version KeyPlans check, 2026-12-18

The fixed qualification source is Magpie
`d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf`. A compatibility spot-check
also ran against public upstream commit
[`2cf5f35ef09add4d86eb5d5bdf613897b12688be`](https://github.com/yetone/magpie/commit/2cf5f35ef09add4d86eb5d5bdf613897b12688be),
committed 2026-12-17 at 18:55 UTC. The ten presets retain their plan IDs
and endpoint selection. Volcengine's Agent Plan adds
`deepseek-v4.1-flash-1214` and its plan facts; the other nine presets have
no plan-definition changes.

The newer `Provider.Edited` timestamp advances after a user proxy edit. The
cross-version comparator excludes only the serialized `edited` field and
checks that the timestamp advances. Every other persisted field remains
under exact comparison. The newer `AccountAdded` field stores account- or
Key-specific extra models. The real save handler retains that field during a
proxy edit. Each preset's synthetic second Key was given one extra model,
then the probe verified that the saved state still lets only that Key serve
it. The source also shows `ReplaceKey` migrating `AccountAdded` by KeyID, and
a separate runtime probe now exercises the replacement path through the real
`/keys/replace` handler across all ten presets.

These results remain synthetic configuration checks. They do not contact a
vendor, authenticate a real account, send model requests, or prove live proxy
traffic. They do not establish a support list or make DTO-based provider
reconstruction safe.

| Selection | Result | Package runtime | Local evidence |
| --- | --- | --- | --- |
| `GOPROXY=off P0_MAGPIE_SOURCE=/private/tmp/magpie-upstream-compare bash spikes/p0/admin-api/run.sh -run '^TestP0ProxyKeyPlans' -count=3 -timeout=3m` | 3 top-level probes / 30 leaf cases per repetition; all three pass, no skips | 45.559s | `runtime/p0-admin-api-key-plans-rotation-upstream-2cf5f35-repeat-current.log` |
| `GOPROXY=off bash spikes/p0/admin-api/run.sh -run '^TestP0ProxyKeyPlans' -count=3 -timeout=3m` | 3 top-level probes / 30 leaf cases per repetition; all three pass, no skips | 32.980s | `runtime/p0-admin-api-key-plans-rotation-fixed-d4ac6cb-repeat-current.log` |
| `GOPROXY=off bash spikes/p0/write-lock/run.sh -run '^TestP0Proxy(Binding|DTO|Guard|Scope|Gemini|Key|KeyPlans|Plugin|Isolated|Copilot|ChatGPTAPI|Cycle|WriteLock)' -count=3 -timeout=6m` | 48 top-level probes / 231 leaf cases per repetition; all three pass, no skips | 205.894s | `runtime/p0-h-key-plans-rotation-regression-current.log` |

### Key rotation runtime check, 2026-12-18

`TestP0ProxyKeyPlansAccountAddedFollowsKeyRotation` submits a synthetic
secondary Key replacement to the real `/keys/replace` handler for each
KeyPlans preset. Both the fixed source and the newer upstream preserve the
target Key's plan and proxy, preserve the primary Key's plan and proxy, and
remove the old KeyID mapping. On the newer upstream, the probe additionally
verifies that the target Key's `AccountAdded` model moves to the new KeyID
alone and persists under that ID. The fixed source predates `AccountAdded`,
so it can verify the proxy and plan migration only.

The fixed-source and upstream focused selections each contain 3 top-level
probes / 30 leaf cases per repetition. Each passed three consecutive
repetitions with no skips. The combined P0-H selection passed 48 top-level
probes / 231 leaf cases per repetition three times with no skips. The tests
use synthetic credentials and offline network protection. They do not contact
providers, authenticate real accounts, or send model requests.

### Official release-source check, 2026-12-18

The official Magpie source tag `v0.1.6663` points to
[`4b04acd21bd422a9d8bcf43be287d3df59b27fef`](https://github.com/yetone/magpie/commit/4b04acd21bd422a9d8bcf43be287d3df59b27fef).
The corresponding [release workflow run](https://github.com/yetone/magpie-releases/actions/runs/50334629656)
checked out `v0.1.6663`; its macOS ARM64 job log reports
`HEAD is now at 4b04acd`. The run completed successfully. The source-to-release
mapping and the limits of this evidence are recorded in
[`docs/compatibility-evidence.md`](../../../docs/compatibility-evidence.md).

This source is 46 commits ahead of `2cf5f35ef09add4d86eb5d5bdf613897b12688be`.
It adds ModelScope as a multi-region KeyPlans preset and updates Volcengine
plan models. The probe now includes ModelScope when the tested source marks it
as KeyPlans, while the older fixed source continues to run its original ten
presets.

| Selection | Result | Package runtime | Local evidence |
| --- | --- | --- | --- |
| `GOPROXY=off P0_MAGPIE_SOURCE=/private/tmp/magpie-release-v0.1.6663 bash spikes/p0/admin-api/run.sh -run '^TestP0ProxyKeyPlans' -count=3 -timeout=3m` | 3 top-level probes / 33 leaf cases per repetition; all three pass, no skips | 54.645s | `runtime/p0-admin-api-key-plans-release-v0.1.6663-modelscope.log` |
| `GOPROXY=off bash spikes/p0/admin-api/run.sh -run '^TestP0ProxyKeyPlans' -count=3 -timeout=3m` | 3 top-level probes / 30 leaf cases per repetition; all three pass, no skips | 31.804s | `runtime/p0-admin-api-key-plans-fixed-d4ac6cb-release-refresh.log` |

These remain synthetic source-handler tests. They do not install or launch the
Magpie application, qualify the release binary as a plugin host, contact
vendors, or validate real account and proxy traffic.

### Full P0-H regression on the official release source

The shared persisted-state comparator now excludes only the upstream
`Provider.Edited` audit timestamp. All other persisted fields remain strict.
The full admin-api and P0-H write-lock selection was rerun three times against
both the official release source and the fixed qualification source.

| Selection | Result | Package runtime | Local evidence |
| --- | --- | --- | --- |
| Official `v0.1.6663` / `4b04acd21bd422a9d8bcf43be287d3df59b27fef` | 48 top-level probes / 216 leaf cases per repetition; all three pass, no skips | 234.820s | `runtime/p0-h-key-plans-official-v0.1.6663-fixed.log` |
| Fixed qualification source / `d4ac6cbfb02321df7bcb1f2f4dc88d2eca110bcf` | 48 top-level probes / 213 leaf cases per repetition; all three pass, no skips | 203.640s | `runtime/p0-h-key-plans-fixed-after-edited.log` |

The write-lock selection still reports its documented
`external-between-read-and-save` limit. A local writer lock cannot stop an
external write that occurs between the reviewed read and the final save. This is
a known concurrency boundary, and both test runs pass.

These remain synthetic source-handler tests. They do not install or launch the
Magpie application, qualify the release binary as a plugin host, contact
vendors, or validate real account and proxy traffic.

### Full P0-H regression on official v0.1.6712

The official Magpie tag `v0.1.6712` points to
[`439ca1031225f13a4be7d0a1d193d4a31cdba325`](https://github.com/yetone/magpie/commit/439ca1031225f13a4be7d0a1d193d4a31cdba325).
The same full admin-api and P0-H write-lock selection was run three times on
that source after applying the test overlay.

| Selection | Result | Package runtime | Local evidence |
| --- | --- | --- | --- |
| Official `v0.1.6712` / `439ca1031225f13a4be7d0a1d193d4a31cdba325` | 48 top-level probes / 216 leaf cases per repetition; all three pass, no skips | 234.522s | `runtime/p0-h-key-plans-official-v0.1.6712.log` |

The run included the official source's current KeyPlans preset set and the
existing binding, identity, readback, cycle, isolation, and write-lock probes.
The documented `external-between-read-and-save` limit remains. These are
synthetic source-handler tests. They do not install or launch Magpie, qualify
the release binary as a plugin host, contact vendors, or validate real
account and proxy traffic.

## P0-E: existing isolated Claude and a remaining mode-flip race

This is another **bounded throwaway isolation probe**, not product code or a
support whitelist. `p0_proxy_isolated_test.go` adds a candidate on top of D's
unchanged strict GET candidate, requiring existing actual Claude public
`isolated=true`. It never sets the mode in an edit payload, suggests enabling
it to gain eligibility, or supplies a public mode-switch workflow. The handler
preserves its current old Isolated value. All A/B/C/D predicates and historical
counterexamples remain unchanged. D's ordinary-Claude PASS results by themselves
do not establish absence of Claude Code environment writes.

### Exact synthetic state and narrower positive claim

Fixture setup first uses lower-level provider.Save with Isolated=true and
checks that Stored really retains it. A rich E seed explicitly has
SwitchOnly=false, since the ordinary isolated mode refuses SwitchOnly; it is
not a claim to preserve or admit that incompatible original rich setting.
All other persistent Provider fields are compared in their actual seeded form.

At this SHA isolated Claude has no CLI Active/Held account. A current public
Magpie login, not `Active=true`, supplies the full normalized binding key.
The original complete A+B fixture actually exposes remembered CLI-held A as
lapsed while isolated; the unchanged D predicate and E both reject that whole
provider with **zero save calls**. This actual-GET negative is asserted during
each E fixture setup, rather than deleting its lapsed field in public JSON.

The separate positive fixture seeds **only independent Magpie login B** in
the test-owned saved-login store and B's standard per-account configuration
directory, leaving synthetic CLI A's profile and credentials intact. Its real
formal GET must show isolated=true, exactly one non-lapsed B and Active=false;
the stored B must not be Held. This is a narrow B-only state, **not support for
every isolated account history** and not instructions to clean up a user's
login records. The candidate payload still comes exclusively from real GET.

### Eight leaf cases

- **3 real-handler positive file controls:** owned valid settings+ownership
  record (rich compatible seed); both files absent plus genuinely omitted
  empty accountProxies for first binding (default seed); invalid
  JSON settings plus existing record (rich compatible seed). After one save,
  the whole Stored Provider permits only the target accountProxies entry to
  change; Isolated remains true. The client files are checked exactly for
  existence, bytes, permissions and observed mtime. Absent files must not be
  created, including the ownership record. An old mtime on existing fixture
  files makes replacement visible even on coarse filesystems.
- **4 pure DTO unit refusal controls:** isolated false/missing/null/string
  inputs all reject before any save and leave Stored unchanged. They are
  explicitly mutated unit inputs, not claimed actual GET output.
- **1 deterministic external-mode-flip control:** a reviewed true snapshot and
  actual fresh true GET are followed by an external lower Save of false in
  beforeSave. This is test instrumentation, not a claimed formal mode-toggle
  API. It attests false in Stored, explicitly refreshes test account discovery,
  and verifies actual GET rediscovery of CLI A. Lower Save itself may sync;
  the test re-arms and attests the exact owned synthetic file baseline before
  the subsequent real handler save, so that later file deltas are attributable
  to that handler rather than the earlier external write. It expects unknown,
  one guard save, no retry/rollback and real proxy synchronization for active
  **CLI A, not requested target B**. This demonstrates non-CAS, not a real-user
  workflow or successful native-client routing.

Positive controls and the race also snapshot synthetic CLI credentials and
both profile locations for byte/existence/permission/mtime equality. Settings
and identity are separate oracles; unchanged identity does not mean unchanged
environment. No real profile, real credential, CLI, keychain or vendor network
request is used. Existing HOME/CLAUDE_CONFIG_DIR/NO_KEYCHAIN/offline isolation
remains in force. Health remains unverified and the state name remains
config-observed/health-unverified, never safe or CLI-success.

### E diagnostic history and execution

Commands use the already cached exact Go 1.26.8 binary on PATH with
`GOPROXY=off GOSUMDB=off`; no installation/download is needed. Runner toolchain,
cache and readonly module flags are unchanged apart from the fifth test overlay
and Isolated selector.

The initial command using the system Go shim plus disabled checksum database
exited 1 before compiling/running tests: toolchain verification reported
`checksum database disabled by GOSUMDB=off`. Selecting the already cached exact
binary avoids that shim's download/verification path without enabling network.
The first actual E run then passed the three file and four DTO-refusal cases,
but failed the race's actual Active-CLI-A assertion (package 4.539s). The fixture
had changed stored mode without refreshing discovery cached under isolated
mode. This failure is retained; it is not an upstream defect or evidence of
successful synchronization. The single targeted correction explicitly refreshes
discovery after the external mode write and still requires real GET evidence;
no Active or lapsed public field is fabricated.

| Selection | Result | Package runtime | Local evidence |
| --- | --- | --- | --- |
| E-only after the targeted fixture correction | exit 0; 3 top-level / 8 leaf cases PASS | 3.777s | `runtime/p0-admin-api-isolated-revised.log` |
| Full A–E selection before root added first-binding to the missing-files case, `-count=3`, cached Go and network disabled | exit 0; 27 top-level / 137 leaf cases per repetition, all three same-process repetitions PASS | 102.275s | `runtime/p0-admin-api-isolated-combined-repeat.log` |
| Root final A–E after first-binding refinement, `-count=3`, cached Go and network disabled | exit 0; 27 top-level / 137 leaf cases per repetition, all three PASS | 89.394s | `runtime/p0-e-admin-root-final-repeat.log` |

The full run includes the final explicit Stored attestation that Isolated is
true and SwitchOnly is false. Earlier setup/test diagnostics are retained in
`runtime/p0-admin-api-isolated-initial.log` and
`runtime/p0-admin-api-isolated-first-tests.log`. Final gofmt, shell syntax and
diff whitespace checks passed. No upstream source/module file was changed,
and no production binding or actual-profile authorization follows from E.

### Two independent Magpie logins while Claude remains isolated

The extended E probe keeps `isolated=true` and seeds two independently
usable Magpie-owned logins, B and C, with separate synthetic credentials and
per-account directories. Synthetic Claude Code files still identify CLI
account A. Distinct pre-existing account proxies are changed independently,
then restored to their original values. Every save compares the complete
stored provider and public readback.

The formal `POST /login/switch` attempt returns HTTP 400 with the isolated-mode
refusal and leaves the current gateway account unchanged. The formal
`POST /provider/arrange` action reorders B and C in both directions. The
gateway's `provider.FirstLogin` follows the new order, while
`provider.ProxyOfLogin` continues resolving each login to its own proxy.
Neither operation changes the five observed synthetic Claude Code files.
Their existence, bytes, permissions and modification times are checked, and
the credential/profile contents are confirmed to still identify CLI account A.

This verifies Magpie's saved-account preference and configuration behavior.
It does not launch Claude Code, inspect a live Claude Code process, send a
model request, or measure outbound traffic. No actual account or user file is
used.

| Selection | Result | Package runtime | Local evidence |
| --- | --- | --- | --- |
| `^TestP0ProxyIsolated` with `-count=3` | 4 top-level probes / 9 leaf cases per repetition; all three pass, no skips | 12.044s | `runtime/p0-admin-api-isolated-dual-focused-repeat.log` |
| Complete admin-api selection with `-count=3` | 35 top-level probes / 181 leaf cases per repetition; all three pass, no skips | 153.584s | `runtime/p0-admin-api-isolated-dual-full-repeat.log` |
| Admin-api selection plus P0-H with `-count=3` | 37 top-level probes / 191 leaf cases per repetition; all three pass, no skips | 165.275s | `runtime/p0-h-isolated-dual-combined-repeat.log` |

## P0-G binding and switching

Run the [overlay](p0_proxy_cycle_test.go) with the same cached toolchain and
offline setup as E. For G alone use `bash spikes/p0/admin-api/run.sh -run '^TestP0ProxyCycle'`.
The original 29-test run (124.067s) predates Restore and RestoreBoundaries.
On macOS ARM64 the expanded G selection passed 4 top-level tests and 23 leaf
cases in 18.092s. A–E + G passed three times in one process in 141.590s
(exit 0, 31 top-level tests and 160 leaf cases per repetition, no skips).
Local logs are `runtime/p0-g-cycle-focused.log` and `runtime/p0-g-restore-combined-repeat.log`.

```sh
GOPROXY=off GOENV=off bash spikes/p0/admin-api/run.sh -count=3 -timeout=6m
```

For the ordinary-Claude macOS boundary, repeat only the matching subtests with
the synthetic keychain disabled:

```sh
bash spikes/p0/admin-api/run.sh -run '^TestP0ProxyCycle(PublicEdits|Switch)$/claude$' -count=3 -timeout=6m
```

This selection passed two top-level probes and two Claude leaf cases per
repetition, three times with no skips (5.136s). On return to CLI-only A, the
stock handler refused the switch and B remained active with both proxy
bindings unchanged. The final account-proxy unbind restored gateway fallback
to the provider proxy and removed only the owned Claude Code environment
variables and ownership record. The offline test guard refused the fixture's
placeholder network attempt. Log: `runtime/p0-admin-api-ordinary-claude-boundaries-repeat.log`.

- Restore starts with an explicit proxy for the first identity in each of six
  fixtures. It binds twice and restores the original public value once. It checks
  the stored provider, stock selection and public snapshot excluding `egress`.
  When another writer changes the target, both stale and refreshed previews
  must refuse restoration with zero saves. A fresh preview alone proves no ownership.
- RestoreBoundaries uses Codex to check return to inheritance, sibling drift before
  dispatch, simulated response loss and unavailable readback, an external edit
  after dispatch, and an invalid request. Uncertain outcomes have one attempted
  save and no retry or rollback. There is still a race between GET and save.
  The original value is held in memory only. No recovery across restarts was tested.

- PublicEdits makes 33 handler saves per run. Starting with no overrides, each
  selectable identity gets a first binding, a replacement and a removal. The
  public form uses B's named fields plus C's four scalar settings. Each step
  compares the full stored provider and public snapshot (except `egress`),
  then checks stock proxy selection. The last removal sends an empty object.
  G uses known fixture states and leaves D/E's admission checks unchanged.
- Switch starts with two distinct preconfigured proxies. Each selection calls
  the stock login or key action, then checks the active identity, current
  `ProxyChoice`, both per-identity choices and both maps. Codex, Gemini, custom
  keys and mixed plugin accounts switched both ways. Claude switched to B.
  Returning to CLI-only A gave HTTP 400 with `MAGPIE_NO_KEYCHAIN` on macOS.
  B remained active with its managed HTTP settings and both bindings intact.
- The mixed plugin initially failed before the first save because the synthetic
  auth records lacked the account IDs expected from cached declarations. The
  final setup supplies those IDs in the synthetic records and lets stock code
  derive accounts. The test uses `plugin.UseCached` and `plugin.ProxyFor`.
  The offline guard blocked an initial automatic Bun download attempt. The
  final fixture points `MAGPIE_BUN` at an absent temporary path. Background
  refresh can log a missing executable. No third-party plugin is executed.
- The first managed Claude assertion assumed provider fallback also applied to
  the client after removing the last override. The corrected test checks that
  the gateway keeps that fallback and the managed client variables and ownership
  record disappear. The separate switch test first lacked the unrelated env
  sentinel, then got a keychain refusal without B's directory. Only B received
  an independent synthetic account directory for the final switch case.
  No real keychain was enabled. No outbound AI request or session was tested.
