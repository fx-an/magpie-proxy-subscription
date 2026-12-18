package gui

// P0-D THROWAWAY, pinned to d4ac6cbf, not a product adapter or write approval.
// D deliberately does not alter C's predicate or its historical counterexamples.
// Only formal GET bytes feed the candidate; Stored is seed/oracle only.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"strings"
	"testing"

	"github.com/yetone/magpie/internal/egress"
	"github.com/yetone/magpie/internal/provider"
)

func p0ProxyScopeCandidate(raw []byte, target string) (map[string]any, error) {
	return p0ProxyNativeScopeCandidate(raw, target, "codex", "claude")
}

// Gemini is checked separately from the historical Codex/Claude predicate.
// Keeping this as a test-only entry point prevents the existing candidate
// from silently broadening its scope.
func p0ProxyGeminiCandidate(raw []byte, target string) (map[string]any, error) {
	return p0ProxyNativeScopeCandidate(raw, target, "gemini")
}

func p0ProxyNativeScopeCandidate(raw []byte, target string, supported ...string) (map[string]any, error) {
	var public providerJSON // strict, fixed-SHA PUBLIC response schema only
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err := d.Decode(&public); err != nil {
		return nil, fmt.Errorf("unknown or mistyped public schema")
	}
	if d.Decode(new(any)) != io.EOF {
		return nil, fmt.Errorf("trailing public input")
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || fields == nil {
		return nil, fmt.Errorf("not a provider object")
	}
	nativeSupported := false
	for _, id := range supported {
		if public.ID == id {
			nativeSupported = true
			break
		}
	}
	if !nativeSupported || public.Preset != "" || public.Move != nil || public.Account == nil || public.Account.Agent != public.ID || public.Account.Builtin != "" || public.Account.WSL != "" {
		return nil, fmt.Errorf("not the supported native identity")
	}
	chosen := bytes.TrimSpace(fields["chosen"])
	if len(chosen) == 0 || chosen[0] != '[' || len(public.Chosen) != 0 {
		return nil, fmt.Errorf("chosen must be a present empty array")
	}
	for _, key := range []string{"noModels", "bestInFamily", "freeOnly"} {
		if string(bytes.TrimSpace(fields[key])) != "false" {
			return nil, fmt.Errorf("model policy is not the narrow explicit default")
		}
	}
	if public.NativeCompaction && !public.CarriesCompaction {
		return nil, fmt.Errorf("unsupported native compaction state")
	}
	key := strings.ToLower(strings.TrimSpace(target))
	known := map[string]bool{}
	for _, login := range public.Account.Logins {
		user := strings.ToLower(strings.TrimSpace(login.User))
		if user == "" || known[user] || login.Agent != public.ID || login.Token || login.AccessOnly || login.Paused || login.Lapsed != "" {
			return nil, fmt.Errorf("ambiguous or unknown login identity")
		}
		known[user] = true
	}
	if !known[key] {
		return nil, fmt.Errorf("target absent from current public logins")
	}
	// Pinned providers.go:345,1296: omitempty omits nil AND empty maps, and
	// providerInfo copies the effective map directly. ONLY absence defaults nil;
	// explicit null, mistyped objects or null/non-string values are not absence.
	if proxyMap, present := fields["accountProxies"]; present {
		proxyMap = bytes.TrimSpace(proxyMap)
		if len(proxyMap) == 0 || proxyMap[0] != '{' {
			return nil, fmt.Errorf("present proxy map is not an object")
		}
		var entries map[string]json.RawMessage
		if json.Unmarshal(proxyMap, &entries) != nil {
			return nil, fmt.Errorf("invalid proxy map")
		}
		for user, rawValue := range entries {
			var value string
			if user == "" || user != strings.ToLower(strings.TrimSpace(user)) || json.Unmarshal(rawValue, &value) != nil || value == "" || value != strings.TrimSpace(value) {
				return nil, fmt.Errorf("noncanonical proxy entry")
			}
			// A canonical orphan is data to preserve, NOT a selectable target.
			// Do not repair, delete or require an authenticated login for it.
		}
	}
	var dto p0ProxyDTO
	if json.Unmarshal(raw, &dto) != nil {
		return nil, fmt.Errorf("invalid mapped DTO")
	}
	form := p0ProxyDTOForm(dto, key, "http://127.0.0.1:19401")
	form["pinUpstream"], form["unredacted"] = public.PinUpstream, public.Unredacted
	form["countFree"], form["billing"] = public.CountFree, public.Billing
	return form, nil
}

// This is a non-egress PUBLIC SNAPSHOT check, not a general settings projection.
// Nothing else (models, account metadata, limits, routing, etc.) is filtered.
// Egress is parsed by the strict schema first, then excluded ONLY for comparison:
// providers.go:1391-1395 calls egress.Worst(ClaudeProxies()), whose Of consults
// cache and current ClaudeWaysOut policy, not persisted Provider configuration.
func p0ProxyScopeSnapshot(t *testing.T, raw []byte) []byte {
	t.Helper()
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	delete(fields, "egress")
	return p0ProxyBindingJSON(t, fields)
}

func p0ProxyScopeAttempt(ops *p0ProxyGuardIO, reviewed []byte, target string) string {
	return p0ProxyScopeAttemptWithCandidate(ops, reviewed, target, p0ProxyScopeCandidate)
}

type p0ProxyScopeCandidateFunc func([]byte, string) (map[string]any, error)

func p0ProxyScopeAttemptWithCandidate(
	ops *p0ProxyGuardIO,
	reviewed []byte,
	target string,
	candidate p0ProxyScopeCandidateFunc,
) string {
	form, err := candidate(reviewed, target)
	if err != nil {
		return "rejected"
	}
	now := p0ProxyDTOReadRaw(ops.t, ops.id)
	if _, err := candidate(now, target); err != nil || !p0ProxyGuardJSONEqual(p0ProxyScopeSnapshot(ops.t, reviewed), p0ProxyScopeSnapshot(ops.t, now)) {
		return "conflict"
	}
	w, err := ops.save(form)
	if err != nil || w.Code != http.StatusOK || ops.readAfterFail {
		return "unknown" // never retry or rollback; at most one handler dispatch
	}
	var expected map[string]json.RawMessage
	_ = json.Unmarshal(reviewed, &expected)
	expected["accountProxies"] = p0ProxyBindingJSON(ops.t, form["accountProxies"])
	after := p0ProxyDTOReadRaw(ops.t, ops.id)
	if _, err := candidate(after, target); err != nil || !p0ProxyGuardJSONEqual(p0ProxyScopeSnapshot(ops.t, p0ProxyBindingJSON(ops.t, expected)), p0ProxyScopeSnapshot(ops.t, after)) {
		return "unknown"
	}
	return "config-observed/health-unverified"
}

func p0ProxyScopeSeed(t *testing.T, id string, rich bool) provider.Provider {
	t.Helper()
	egress.Forget() // deterministic no-cache observations; no health lookup
	t.Cleanup(egress.Forget)
	return p0ProxyGuardSeed(t, id, rich)
}

func TestP0ProxyScopeFirstBindingFromOmittedMap(t *testing.T) {
	for _, id := range []string{"codex", "claude"} {
		for _, rich := range []bool{false, true} {
			for _, empty := range []bool{false, true} {
				t.Run(fmt.Sprintf("%s/rich=%t/empty=%t", id, rich, empty), func(t *testing.T) {
					seed := p0ProxyScopeSeed(t, id, rich)
					seed.AccountProxies = nil
					if empty {
						seed.AccountProxies = map[string]string{}
					}
					if err := provider.Save(seed); err != nil {
						t.Fatal(err)
					}
					before := p0ProxyBindingStored(t, id)
					if len(before.AccountProxies) != 0 {
						t.Fatal("first-binding seed did not actually clear stored map")
					}
					// Save normalizes both input representations to nil. Assert
					// the ACTUAL GET omission, not an invented DTO missing field.
					raw := p0ProxyDTOReadRaw(t, id)
					var fields map[string]json.RawMessage
					_ = json.Unmarshal(raw, &fields)
					if _, present := fields["accountProxies"]; present {
						t.Fatal("formal GET did not omit the stored empty map")
					}
					target := p0ProxyDTOTarget(t, p0ProxyDTORead(t, id))
					ops := &p0ProxyGuardIO{t: t, id: id}
					if state := p0ProxyScopeAttempt(ops, raw, "  "+strings.ToUpper(target)+"  "); state != "config-observed/health-unverified" || ops.saves != 1 {
						t.Fatalf("first-binding state=%s saves=%d", state, ops.saves)
					}
					before.AccountProxies = map[string]string{strings.ToLower(strings.TrimSpace(target)): "http://127.0.0.1:19401"}
					p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, id))
				})
			}
		}
	}
}

func TestP0ProxyScopeCanonicalOrphansPreservedNotTargeted(t *testing.T) {
	for _, id := range []string{"codex", "claude"} {
		for _, rich := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/rich=%t", id, rich), func(t *testing.T) {
				seed := p0ProxyScopeSeed(t, id, rich)
				orphans := map[string]string{"p0-old@example.invalid · team · workspace old": "http://127.0.0.1:19481", "p0-retired@example.invalid": "direct"}
				maps.Copy(seed.AccountProxies, orphans)
				if err := provider.Save(seed); err != nil {
					t.Fatal(err)
				}
				before := p0ProxyBindingStored(t, id)
				for key, value := range orphans {
					if before.AccountProxies[key] != value {
						t.Fatal("orphan did not persist in seed")
					}
				}
				raw := p0ProxyDTOReadRaw(t, id)
				target := p0ProxyDTOTarget(t, p0ProxyDTORead(t, id))
				for orphan := range orphans {
					ops := &p0ProxyGuardIO{t: t, id: id}
					if state := p0ProxyScopeAttempt(ops, raw, orphan); state != "rejected" || ops.saves != 0 {
						t.Fatalf("orphan selected as target: %s/%d", state, ops.saves)
					}
				}
				ops := &p0ProxyGuardIO{t: t, id: id}
				if state := p0ProxyScopeAttempt(ops, raw, target); state != "config-observed/health-unverified" || ops.saves != 1 {
					t.Fatalf("orphan preservation: %s/%d", state, ops.saves)
				}
				before.AccountProxies[target] = "http://127.0.0.1:19401"
				p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, id))
			})
		}
	}
}

func TestP0ProxyScopeSaveNormalizesNoncanonicalMapBeforeGET(t *testing.T) {
	for _, id := range []string{"codex", "claude"} {
		t.Run(id, func(t *testing.T) {
			seed := p0ProxyScopeSeed(t, id, false)
			seed.AccountProxies = map[string]string{"  P0-ORPHAN@Example.Invalid · Team  ": "  http://127.0.0.1:19482  "}
			if err := provider.Save(seed); err != nil {
				t.Fatal(err)
			}
			before := p0ProxyBindingStored(t, id)
			key := "p0-orphan@example.invalid · team"
			if len(before.AccountProxies) != 1 || before.AccountProxies[key] != "http://127.0.0.1:19482" {
				t.Fatal("normal save did not canonicalize seed as audited")
			}
			public := p0ProxyDTORead(t, id)
			if public.AccountProxies[key] != before.AccountProxies[key] || len(public.AccountProxies) != 1 {
				t.Fatal("formal GET not already normalized")
			}
			ops := &p0ProxyGuardIO{t: t, id: id}
			target := p0ProxyDTOTarget(t, public)
			if state := p0ProxyScopeAttempt(ops, p0ProxyDTOReadRaw(t, id), target); state != "config-observed/health-unverified" || ops.saves != 1 {
				t.Fatalf("normalized map: %s/%d", state, ops.saves)
			}
			before.AccountProxies[target] = "http://127.0.0.1:19401"
			p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, id))
		})
	}
}

func TestP0ProxyScopeRejectsUnsupportedPublicInput(t *testing.T) {
	cases := []string{"map-null", "map-array", "map-string", "value-null", "value-number", "key-uppercase", "key-whitespace", "key-empty", "value-empty", "value-whitespace", "chosen-missing", "chosen-null", "chosen-nonempty", "flag-missing", "flag-null", "flag-string", "noModels", "bestInFamily", "freeOnly", "provider", "preset", "move", "account-missing", "account-agent", "builtin", "wsl", "login-agent", "login-duplicate", "login-empty", "login-token", "login-access", "login-paused", "login-lapsed", "target-absent", "unknown-setting", "unknown-nested", "unknown-egress", "unsupported-compaction"}
	for _, name := range cases {
		t.Run(name, func(t *testing.T) {
			p0ProxyScopeSeed(t, "codex", false)
			before := p0ProxyBindingStored(t, "codex")
			var m map[string]any
			_ = json.Unmarshal(p0ProxyDTOReadRaw(t, "codex"), &m)
			target := p0ProxyDTOTarget(t, p0ProxyDTORead(t, "codex"))
			a := m["account"].(map[string]any)
			ls := a["logins"].([]any)
			login := ls[0].(map[string]any)
			pm := m["accountProxies"].(map[string]any)
			switch name {
			case "map-null":
				m["accountProxies"] = nil
			case "map-array":
				m["accountProxies"] = []any{}
			case "map-string":
				m["accountProxies"] = ""
			case "value-null":
				pm[target] = nil
			case "value-number":
				pm[target] = 1
			case "key-uppercase":
				pm[strings.ToUpper(target)] = "direct"
			case "key-whitespace":
				pm[" "+target] = "direct"
			case "key-empty":
				pm[""] = "direct"
			case "value-empty":
				pm[target] = ""
			case "value-whitespace":
				pm[target] = " direct "
			case "chosen-missing":
				delete(m, "chosen")
			case "chosen-null":
				m["chosen"] = nil
			case "chosen-nonempty":
				m["chosen"] = []string{"p0-model"}
			case "flag-missing":
				delete(m, "noModels")
			case "flag-null":
				m["noModels"] = nil
			case "flag-string":
				m["noModels"] = "false"
			case "noModels", "bestInFamily", "freeOnly":
				m[name] = true
			case "provider":
				m["id"] = p0ProxyBindingAPI
			case "preset":
				m["preset"] = "p0"
			case "move":
				m["move"] = map[string]any{}
			case "account-missing":
				delete(m, "account")
			case "account-agent":
				a["agent"] = "plugin"
			case "builtin":
				a["builtin"] = "p0"
			case "wsl":
				a["wsl"] = "p0"
			case "login-agent":
				login["agent"] = "claude"
			case "login-duplicate":
				a["logins"] = append(ls, ls[0])
			case "login-empty":
				login["user"] = " "
			case "login-token":
				login["token"] = true
			case "login-access":
				login["accessOnly"] = true
			case "login-paused":
				login["paused"] = true
			case "login-lapsed":
				login["lapsed"] = "p0"
			case "target-absent":
				target = "p0-stable-id"
			case "unknown-setting":
				m["futureSetting"] = true
			case "unknown-nested":
				a["futureSetting"] = true
			case "unknown-egress":
				m["egress"] = map[string]any{"state": "unknown", "futureSetting": true}
			case "unsupported-compaction":
				m["nativeCompaction"], m["carriesCompaction"] = true, false
			}
			// These mutations are schema/guard unit inputs, NOT claims that
			// the actual handler produced noncanonical or future public data.
			ops := &p0ProxyGuardIO{t: t, id: "codex"}
			if state := p0ProxyScopeAttempt(ops, p0ProxyBindingJSON(t, m), target); state != "rejected" || ops.saves != 0 {
				t.Fatalf("unsupported input: %s/%d", state, ops.saves)
			}
			p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "codex"))
		})
	}
}

func TestP0ProxyScopeNonEgressDriftStillConflictsOrUnknown(t *testing.T) {
	for _, mode := range []string{"pre-settings", "post-settings", "post-account-map"} {
		t.Run(mode, func(t *testing.T) {
			p0ProxyScopeSeed(t, "claude", true)
			raw := p0ProxyDTOReadRaw(t, "claude")
			target := p0ProxyDTOTarget(t, p0ProxyDTORead(t, "claude"))
			ops := &p0ProxyGuardIO{t: t, id: "claude"}
			external := func() {
				// A real handler write using GET only, not a raw state mutation.
				form, err := p0ProxyScopeCandidate(p0ProxyDTOReadRaw(t, "claude"), target)
				if err != nil {
					t.Fatal(err)
				}
				if mode == "post-account-map" {
					form["accountProxies"].(map[string]string)["p0-claude-b@example.invalid"] = "http://127.0.0.1:19499"
				} else {
					form["pinUpstream"] = false
				}
				p0ProxyBindingSave(t, form, http.StatusOK)
			}
			want, saves := "unknown", 1
			if mode == "pre-settings" {
				external()
				want, saves = "conflict", 0
			} else {
				ops.afterSave = external
			}
			if state := p0ProxyScopeAttempt(ops, raw, target); state != want || ops.saves != saves {
				t.Fatalf("non-egress drift: %s/%d want %s/%d", state, ops.saves, want, saves)
			}
			stored := p0ProxyBindingStored(t, "claude")
			if mode == "post-account-map" {
				if stored.AccountProxies["p0-claude-b@example.invalid"] != "http://127.0.0.1:19499" {
					t.Fatal("external map change did not persist")
				}
			} else if stored.PinUpstream {
				t.Fatal("external effective setting change did not persist")
			}
		})
	}
}

func TestP0ProxyScopeClaudeEgressIsNotConfigOrHealthProof(t *testing.T) {
	p0ProxyScopeSeed(t, "claude", true)
	before := p0ProxyBindingStored(t, "claude")
	raw := p0ProxyDTOReadRaw(t, "claude")
	target := p0ProxyDTOTarget(t, p0ProxyDTORead(t, "claude"))
	ops := &p0ProxyGuardIO{t: t, id: "claude"}
	if state := p0ProxyScopeAttempt(ops, raw, target); state != "config-observed/health-unverified" || ops.saves != 1 {
		t.Fatalf("Claude egress separation: %s/%d", state, ops.saves)
	}
	after := p0ProxyDTOReadRaw(t, "claude")
	var a, b providerJSON
	_ = json.Unmarshal(raw, &a)
	_ = json.Unmarshal(after, &b)
	if a.Egress == nil || b.Egress == nil || a.Egress.Via == b.Egress.Via || a.Egress.State != egress.Unknown || b.Egress.State != egress.Unknown {
		t.Fatal("must demonstrate actual egress Via change while health stays unverified")
	}
	before.AccountProxies[target] = "http://127.0.0.1:19401"
	p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "claude"))
	t.Log("only egress excluded from exact public snapshot check; both health states unknown; no lookup, CLI request or health proof")
}
