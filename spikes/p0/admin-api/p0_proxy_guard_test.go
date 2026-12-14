package gui

// P0-C throwaway experiment, NOT a production adapter or admission guarantee.
// The candidate only sees formal providerJSON bytes. The pinned upstream public
// DTO type supplies a strict schema; no provider.Provider is used as input to
// the candidate/form. Internal state appears only in synthetic seed/oracles.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/yetone/magpie/internal/catalog"
	"github.com/yetone/magpie/internal/provider"
)

func p0ProxyGuardCandidate(raw []byte, target string) (map[string]any, error) {
	var public providerJSON // public response schema at the pinned SHA only
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err := d.Decode(&public); err != nil {
		return nil, fmt.Errorf("unknown or mistyped public schema")
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || fields == nil {
		return nil, fmt.Errorf("not a provider object")
	}
	if public.ID != "codex" && public.ID != "claude" || public.Preset != "" || public.Move != nil || public.Account == nil || public.Account.Agent != public.ID || public.Account.Builtin != "" || public.Account.WSL != "" {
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
	// Proxy keys use upstream accountKey: lower+trim of the COMPLETE User,
	// never just the email. Stable savedLogin.ID is not this binding key.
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
		return nil, fmt.Errorf("target identity absent from public logins")
	}
	proxyMap := bytes.TrimSpace(fields["accountProxies"])
	if len(proxyMap) == 0 || proxyMap[0] != '{' {
		return nil, fmt.Errorf("proxy map missing or mistyped")
	}
	for user := range public.AccountProxies {
		if !known[user] || user != strings.ToLower(strings.TrimSpace(user)) {
			return nil, fmt.Errorf("proxy map has an unknown account identity")
		}
	}
	var dto p0ProxyDTO
	if json.Unmarshal(raw, &dto) != nil {
		return nil, fmt.Errorf("invalid mapped DTO")
	}
	form := p0ProxyDTOForm(dto, key, "http://127.0.0.1:19401")
	// Audit found these scalar settings have no GUI old-value fallback.
	// Copy their public values explicitly; never reconstruct cap maps from
	// public percentage floats or raw hidden configuration.
	form["pinUpstream"], form["unredacted"] = public.PinUpstream, public.Unredacted
	form["countFree"], form["billing"] = public.CountFree, public.Billing
	return form, nil
}

func p0ProxyGuardJSONEqual(a, b []byte) bool {
	var x, y any
	return json.Unmarshal(a, &x) == nil && json.Unmarshal(b, &y) == nil && reflect.DeepEqual(x, y)
}

type p0ProxyGuardIO struct {
	t             *testing.T
	id            string
	saves         int // increments ONLY when the real admin save handler is called
	beforeSave    func()
	afterSave     func()
	loseResponse  bool
	badRequest    bool
	readAfterFail bool
}

func (io *p0ProxyGuardIO) save(form map[string]any) (*httptest.ResponseRecorder, error) {
	if io.beforeSave != nil {
		io.beforeSave()
	}
	io.saves++
	body := string(p0ProxyBindingJSON(io.t, form))
	if io.badRequest {
		body = "{"
	}
	w := adminDo(io.t, http.MethodPost, "/provider/save", body)
	p0ProxyBindingNoSecrets(io.t, w.Body.String())
	if w.Code != http.StatusOK {
		io.t.Logf("guard save returned HTTP %d", w.Code)
	}
	if io.afterSave != nil {
		io.afterSave()
	}
	if io.loseResponse {
		return nil, fmt.Errorf("synthetic transport lost the response after dispatch")
	}
	return w, nil
}

// States intentionally do not say committed/safe. "observed" means only that
// the public post-read matches; hidden state and post-check races remain.
func p0ProxyGuardAttempt(io *p0ProxyGuardIO, reviewed []byte, target string) string {
	form, err := p0ProxyGuardCandidate(reviewed, target)
	if err != nil {
		return "rejected"
	}
	now := p0ProxyDTOReadRaw(io.t, io.id)
	if _, err := p0ProxyGuardCandidate(now, target); err != nil || !p0ProxyGuardJSONEqual(reviewed, now) {
		return "conflict"
	}
	w, err := io.save(form)
	if err != nil || w.Code != http.StatusOK || io.readAfterFail {
		return "unknown" // no automatic retry or compensating rollback
	}
	var expected map[string]json.RawMessage
	_ = json.Unmarshal(reviewed, &expected)
	expected["accountProxies"] = p0ProxyBindingJSON(io.t, form["accountProxies"])
	after := p0ProxyDTOReadRaw(io.t, io.id)
	if !p0ProxyGuardJSONEqual(p0ProxyBindingJSON(io.t, expected), after) {
		var observed map[string]json.RawMessage
		_ = json.Unmarshal(after, &observed)
		for key, value := range expected {
			if !p0ProxyGuardJSONEqual(value, observed[key]) {
				io.t.Logf("post-read differs at public field %s", key)
			}
		}
		return "unknown"
	}
	return "observed"
}

func p0ProxyGuardSeed(t *testing.T, id string, rich bool) provider.Provider {
	t.Helper()
	p0ProxyBindingSetup(t)
	// CLAUDE_CONFIG_DIR relocates its global profile too. Copy only the
	// synthetic profile this fixture just created, never a user's file.
	profile, err := os.ReadFile(filepath.Join(os.Getenv("HOME"), ".claude.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(os.Getenv("CLAUDE_CONFIG_DIR"), ".claude.json"), profile, 0o600); err != nil {
		t.Fatal(err)
	}
	p0ProxyDTOSeedNativeCatalogs(t)
	p := p0ProxyBindingStored(t, id)
	p.Models, p.NoModels, p.BestInFamily, p.FreeOnly = nil, false, false, false
	if err := provider.Save(p); err != nil {
		t.Fatal(err)
	}
	if !rich {
		return p0ProxyBindingStored(t, id)
	}
	user := "p0-" + id + "-a@example.invalid"
	// Deliberately broad canonical native settings. Values must survive the
	// seed save EXACTLY; otherwise a dropped seed must not count as coverage.
	settings := map[string]any{
		"pinUpstream": true, "unredacted": true, "countFree": true, "billing": "payg",
		"keepLogin": true, "keepLoginAs": user, "restartApp": true,
		"autoSwitch": true, "autoSwitchSet": true, "switchOnly": true,
		"contexts": map[string]int{"*": 64000}, "family": "p0-fixture-family",
		"nativeCompaction": true, "promptAsWritten": true, "additionalTools": true,
		"additionalToolsOff": true, "socket": "off", "capStop": true, "capCareful": true,
		"useFirst": true, "noStandIn": true, "maxConcurrency": 2, "maxAccounts": 1,
		"maxRPM": 30, "maxSessions": 4, "maxImages": map[string]int{"*": 2}, "imageSide": 1024,
		"queueLimit": 3, "queueWait": 7, "noQueue": true, "firstToken": 11,
		"patience": 13, "quotaRest": 17, "quotaResetAt": "08:00", "restCap": 19,
		"limitRestOff": true, "limitRestCap": 23, "retryInPlaceOff": true,
		"priceRate": 1.5, "extraBody": map[string]any{"temperature": 0.25},
		"replyHeaders": []string{"X-P0-Reply"}, "passHeaders": []string{"X-P0-Request"},
		"hiddenDrawers": []string{"p0-image"}, "hiddenVideomakers": []string{"p0-video"},
		"hiddenApiModels":   []string{"p0-embed"},
		"accountModels":     map[string][]string{user: {"p0-dto-" + id + "-a"}},
		"accountModelsSeen": map[string][]string{user: {"p0-dto-" + id + "-a", "p0-dto-" + id + "-b"}},
		"accountModelsAll":  map[string]bool{"p0-" + id + "-b@example.invalid": true},
		"accountNames":      map[string]string{user: "P0 named account"},
		"accountCaps":       map[string]int{user: 42}, "accountCapsPermille": map[string]int{user: 425},
		"accountWindowCaps":         map[string]map[string]int{user: {"week": 63}},
		"accountWindowCapsPermille": map[string]map[string]int{user: {"week": 635}},
		"accountWindowAmounts":      map[string]map[string]float64{user: {"credits": 7.5}},
		"accountConcurrency":        map[string]int{user: 2}, "accountWeights": map[string]int{user: 3},
		"agentAccounts": map[string]string{"codex": user},
	}
	// Claude's GUI rejects a pre-existing nativeCompaction=true even though
	// provider.Save itself can store it. A separate negative probe retains it.
	if id == "claude" {
		delete(settings, "nativeCompaction")
	}
	var raw map[string]json.RawMessage
	_ = json.Unmarshal(p0ProxyBindingJSON(t, p0ProxyBindingStored(t, id)), &raw)
	for key, value := range settings {
		raw[key] = p0ProxyBindingJSON(t, value)
	}
	if err := json.Unmarshal(p0ProxyBindingJSON(t, raw), &p); err != nil {
		t.Fatal(err)
	}
	if err := provider.Save(p); err != nil {
		t.Fatal(err)
	}
	got := p0ProxyBindingStored(t, id)
	var stored map[string]json.RawMessage
	_ = json.Unmarshal(p0ProxyBindingJSON(t, got), &stored)
	for key, want := range settings {
		if !p0ProxyGuardJSONEqual(p0ProxyBindingJSON(t, want), stored[key]) {
			t.Errorf("rich fixture field %s did not survive seed save", key)
		}
	}
	if t.Failed() {
		t.Fatal("fix invalid fixture values before claiming field preservation")
	}
	return got
}

func TestP0ProxyGuardCanonicalNativeCandidate(t *testing.T) {
	for _, id := range []string{"codex", "claude"} {
		for _, rich := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/rich=%t", id, rich), func(t *testing.T) {
				before := p0ProxyGuardSeed(t, id, rich)
				original := before
				original.AccountProxies = maps.Clone(before.AccountProxies)
				public := p0ProxyDTOReadRaw(t, id)
				target := p0ProxyDTOTarget(t, p0ProxyDTORead(t, id))
				io := &p0ProxyGuardIO{t: t, id: id}
				wantState := "observed"
				if id == "claude" {
					wantState = "unknown"
				} // its public egress.Via also changes
				if state := p0ProxyGuardAttempt(io, public, target); state != wantState || io.saves != 1 {
					t.Fatalf("candidate state=%s actual saves=%d", state, io.saves)
				}
				before.AccountProxies[strings.ToLower(strings.TrimSpace(target))] = "http://127.0.0.1:19401"
				afterStored := p0ProxyBindingStored(t, id)
				p0ProxyBindingEqual(t, before, afterStored)
				// Model-list change is synthetic and offline. Compare the
				// edited state and original state against the SAME new list.
				p0ProxyGuardChangeNativeCatalog(t, id)
				changed := p0ProxyDTOIDs(p0ProxyBindingFind(t, id).Exposed())
				if err := provider.Save(original); err != nil {
					t.Fatal(err)
				}
				if !reflect.DeepEqual(changed, p0ProxyDTOIDs(p0ProxyBindingFind(t, id).Exposed())) {
					t.Fatal("model behavior differs after rewriting only the proxy")
				}
			})
		}
	}
}

func p0ProxyGuardChangeNativeCatalog(t *testing.T, id string) {
	t.Helper()
	if id == "codex" {
		p0ProxyBindingWrite(t, catalog.CodexModelsCache(), map[string]any{"models": []map[string]any{
			{"slug": "p0-dto-codex-b", "display_name": "P0 Codex B", "visibility": "list"},
			{"slug": "p0-dto-codex-c", "display_name": "P0 Codex C", "visibility": "list"},
		}})
	} else {
		p0ProxyBindingWrite(t, catalog.CachePath(), map[string]any{
			"anthropic": map[string]any{"id": "anthropic", "name": "P0 Anthropic", "models": map[string]any{
				"p0-dto-claude-b": map[string]any{"id": "p0-dto-claude-b", "name": "P0 Claude B"},
				"p0-dto-claude-c": map[string]any{"id": "p0-dto-claude-c", "name": "P0 Claude C"},
			}},
		})
	}
	catalog.Reset()
	provider.ForgetAccounts()
	ids := p0ProxyDTOIDs(p0ProxyBindingFind(t, id).Available())
	if len(ids) != 2 || !strings.Contains(strings.Join(ids, ","), "-c") || strings.Contains(strings.Join(ids, ","), "-a") {
		t.Fatal("catalog fixture must actually add C and remove A")
	}
}

func TestP0ProxyGuardChosenLengthWitness(t *testing.T) {
	for _, id := range []string{"codex", "claude"} {
		for _, picks := range [][]string{nil, {}, {"p0-unknown"}, {"p0-one", "p0-two"}} {
			t.Run(fmt.Sprintf("%s/len=%d/nil=%t", id, len(picks), picks == nil), func(t *testing.T) {
				p0ProxyGuardSeed(t, id, false)
				seed := p0ProxyBindingStored(t, id)
				seed.Models = picks
				if err := provider.Save(seed); err != nil {
					t.Fatal(err)
				}
				public := p0ProxyDTORead(t, id)
				stored := p0ProxyBindingStored(t, id)
				if (len(public.Chosen) == 0) != (len(stored.Models) == 0) {
					t.Fatal("chosen/raw length witness failed")
				}
			})
		}
	}
}

func p0ProxyGuardRawSeed(t *testing.T, id, field string, value any) {
	t.Helper()
	// Only this test's sandbox file. Preserve the enclosing file's metadata.
	data, err := os.ReadFile(provider.Path())
	if err != nil {
		t.Fatal(err)
	}
	var file map[string]json.RawMessage
	var ps []map[string]json.RawMessage
	_ = json.Unmarshal(data, &file)
	_ = json.Unmarshal(file["providers"], &ps)
	for _, p := range ps {
		if string(p["id"]) == string(p0ProxyBindingJSON(t, id)) {
			p[field] = p0ProxyBindingJSON(t, value)
		}
	}
	file["providers"] = p0ProxyBindingJSON(t, ps)
	p0ProxyBindingWrite(t, provider.Path(), file)
	provider.ForgetAccounts()
}

func TestP0ProxyGuardEmptyChosenHiddenRawCounterexamples(t *testing.T) {
	for _, id := range []string{"codex", "claude"} {
		for _, field := range []string{"pickedFrom", "headers"} {
			t.Run(id+"/"+field, func(t *testing.T) {
				p0ProxyGuardSeed(t, id, false)
				clean := p0ProxyDTOReadRaw(t, id)
				value := any([]string{"p0-old-offered-model"})
				if field == "headers" {
					value = map[string]string{"X-P0-Manual": "p0-value"}
				}
				p0ProxyGuardRawSeed(t, id, field, value)
				before := p0ProxyBindingStored(t, id)
				raw := p0ProxyDTOReadRaw(t, id)
				if !p0ProxyGuardJSONEqual(clean, raw) {
					t.Fatal("hidden raw seed unexpectedly distinguishable in public DTO")
				}
				target := p0ProxyDTOTarget(t, p0ProxyDTORead(t, id))
				io := &p0ProxyGuardIO{t: t, id: id}
				wantState := "observed"
				if id == "claude" {
					wantState = "unknown"
				}
				if state := p0ProxyGuardAttempt(io, raw, target); state != wantState || io.saves != 1 {
					t.Fatalf("expected undetectable loss, got %s with %d saves", state, io.saves)
				}
				after := p0ProxyBindingStored(t, id)
				var a, b map[string]json.RawMessage
				_ = json.Unmarshal(p0ProxyBindingJSON(t, before), &a)
				_ = json.Unmarshal(p0ProxyBindingJSON(t, after), &b)
				if len(a[field]) == 0 || len(b[field]) != 0 {
					t.Fatal("negative fixture did not demonstrate hidden field removal")
				}
				before.AccountProxies[strings.ToLower(strings.TrimSpace(target))] = "http://127.0.0.1:19401"
				if field == "pickedFrom" {
					before.PickedFrom = nil
				} else {
					before.Headers = nil
				}
				p0ProxyBindingEqual(t, before, after)
				t.Logf("LIMIT: chosen=[] candidate cannot observe legacy/manual raw %s; saved field removed. Not proven naturally reachable through native UI.", field)
			})
		}
	}
}

func TestP0ProxyGuardFullIdentityKeys(t *testing.T) {
	p0ProxyGuardSeed(t, "codex", false)
	raw := p0ProxyDTOReadRaw(t, "codex")
	var public providerJSON
	_ = json.Unmarshal(raw, &public)
	users := []string{"P0-Same@Example.Invalid · Team · Workspace A", "P0-Same@Example.Invalid · Team · Workspace B"}
	// Pure public-schema identity unit check only. These are NOT authenticated
	// workspace accounts and this synthetic review DTO must never pass the
	// real fresh-GET check. Actual multiple-workspace discovery is unproven.
	for i, user := range users {
		public.Account.Logins = append(public.Account.Logins, provider.Login{Agent: "codex", User: user, On: true})
		public.AccountProxies[strings.ToLower(user)] = fmt.Sprintf("http://127.0.0.1:%d", 19420+i)
	}
	simulated := p0ProxyBindingJSON(t, public)
	form, err := p0ProxyGuardCandidate(simulated, "  "+strings.ToUpper(users[0])+"  ")
	if err != nil {
		t.Fatal(err)
	}
	proxies := form["accountProxies"].(map[string]string)
	if proxies[strings.ToLower(users[0])] != "http://127.0.0.1:19401" || proxies[strings.ToLower(users[1])] != "http://127.0.0.1:19421" {
		t.Fatal("full suffix identity collapsed")
	}
	io := &p0ProxyGuardIO{t: t, id: "codex"}
	if state := p0ProxyGuardAttempt(io, simulated, users[0]); state != "conflict" || io.saves != 0 {
		t.Fatalf("synthetic review must not bypass actual GET: %s/%d", state, io.saves)
	}
	want := p0ProxyBindingStored(t, "codex")
	for _, absent := range []string{users[0], "p0-same@example.invalid", "p0-same@example.invalid · Team · Workspace Missing", "p0-stable-0"} {
		io := &p0ProxyGuardIO{t: t, id: "codex"}
		if state := p0ProxyGuardAttempt(io, p0ProxyDTOReadRaw(t, "codex"), absent); state != "rejected" || io.saves != 0 {
			t.Fatalf("absent/truncated/stable-id should reject: %s/%d", state, io.saves)
		}
	}
	p0ProxyBindingEqual(t, want, p0ProxyBindingStored(t, "codex"))
	// Actual formal-GET identity normalization does reach exactly one save.
	target := p0ProxyDTOTarget(t, p0ProxyDTORead(t, "codex"))
	actual := &p0ProxyGuardIO{t: t, id: "codex"}
	if state := p0ProxyGuardAttempt(actual, raw, "  "+strings.ToUpper(target)+"  "); state != "observed" || actual.saves != 1 {
		t.Fatalf("known normalized identity: %s/%d", state, actual.saves)
	}
	want.AccountProxies[strings.ToLower(target)] = "http://127.0.0.1:19401"
	p0ProxyBindingEqual(t, want, p0ProxyBindingStored(t, "codex"))
}

func TestP0ProxyGuardUnsupportedClaudeCompaction(t *testing.T) {
	p0ProxyGuardSeed(t, "claude", false)
	seed := p0ProxyBindingStored(t, "claude")
	seed.NativeCompaction = true
	if err := provider.Save(seed); err != nil {
		t.Fatal(err)
	}
	before := p0ProxyBindingStored(t, "claude")
	if !before.NativeCompaction {
		t.Fatal("negative setting did not actually persist")
	}
	io := &p0ProxyGuardIO{t: t, id: "claude"}
	if state := p0ProxyGuardAttempt(io, p0ProxyDTOReadRaw(t, "claude"), p0ProxyDTOTarget(t, p0ProxyDTORead(t, "claude"))); state != "rejected" || io.saves != 0 {
		t.Fatalf("unsupported state should reject before save: %s/%d", state, io.saves)
	}
	p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "claude"))
}

func TestP0ProxyGuardRejectsUnprovedInputWithoutSave(t *testing.T) {
	cases := []string{"chosen-nonempty", "chosen-missing", "chosen-null", "chosen-object", "chosen-string", "flags-missing", "flags-null", "flags-wrong-type", "noModels", "bestInFamily", "freeOnly", "unknown-provider", "unknown-account", "wrong-agent", "duplicate-account", "missing-account", "unknown-setting", "unknown-nested-setting", "unknown-proxy-key"}
	for _, name := range cases {
		t.Run(name, func(t *testing.T) {
			p0ProxyGuardSeed(t, "codex", false)
			if name == "noModels" || name == "bestInFamily" || name == "freeOnly" {
				seed := p0ProxyBindingStored(t, "codex")
				switch name {
				case "noModels":
					seed.NoModels = true
				case "bestInFamily":
					seed.BestInFamily = true
				case "freeOnly":
					seed.FreeOnly = true
				}
				if err := provider.Save(seed); err != nil {
					t.Fatal(err)
				}
			}
			raw := p0ProxyDTOReadRaw(t, "codex")
			target := p0ProxyDTOTarget(t, p0ProxyDTORead(t, "codex"))
			var m map[string]any
			_ = json.Unmarshal(raw, &m)
			switch name {
			case "chosen-nonempty":
				m["chosen"] = []string{"p0-model"}
			case "chosen-missing":
				delete(m, "chosen")
			case "chosen-null":
				m["chosen"] = nil
			case "chosen-object":
				m["chosen"] = map[string]any{}
			case "chosen-string":
				m["chosen"] = ""
			case "flags-missing":
				delete(m, "freeOnly")
			case "flags-null":
				m["noModels"] = nil
			case "flags-wrong-type":
				m["bestInFamily"] = "false"
			case "noModels", "bestInFamily", "freeOnly":
				m[name] = true
			case "unknown-provider":
				m["id"] = p0ProxyBindingAPI
			case "unknown-account":
				target = "unknown@example.invalid"
			case "wrong-agent":
				m["account"].(map[string]any)["agent"] = "plugin"
			case "duplicate-account":
				a := m["account"].(map[string]any)
				ls := a["logins"].([]any)
				a["logins"] = append(ls, ls[0])
			case "missing-account":
				delete(m, "account")
			case "unknown-setting":
				m["futureSetting"] = true
			case "unknown-nested-setting":
				m["account"].(map[string]any)["futureSetting"] = true
			case "unknown-proxy-key":
				m["accountProxies"].(map[string]any)["unknown@example.invalid"] = "direct"
			}
			before := p0ProxyBindingStored(t, "codex")
			io := &p0ProxyGuardIO{t: t, id: "codex"}
			if state := p0ProxyGuardAttempt(io, p0ProxyBindingJSON(t, m), target); state != "rejected" || io.saves != 0 {
				t.Fatalf("expected rejection before handler, got %s saves=%d", state, io.saves)
			}
			p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "codex"))
		})
	}
}

func TestP0ProxyGuardTransactionStatesAndRemainingRace(t *testing.T) {
	for _, mode := range []string{"precheck-conflict", "post-drift", "lost-response-after-commit", "request-400", "post-read-failure", "toctou-lost-update"} {
		t.Run(mode, func(t *testing.T) {
			p0ProxyGuardSeed(t, "codex", false)
			raw := p0ProxyDTOReadRaw(t, "codex")
			target := p0ProxyDTOTarget(t, p0ProxyDTORead(t, "codex"))
			io := &p0ProxyGuardIO{t: t, id: "codex"}
			sibling := "p0-codex-b@example.invalid"
			externalWrites := 0
			external := func() {
				public := p0ProxyDTORead(t, "codex")
				form := p0ProxyDTOForm(public, sibling, "http://127.0.0.1:19499")
				externalWrites++
				p0ProxyBindingSave(t, form, http.StatusOK)
			}
			want, saves := "unknown", 1
			switch mode {
			case "precheck-conflict":
				external()
				want, saves = "conflict", 0
			case "post-drift":
				io.afterSave = external
			case "lost-response-after-commit":
				io.loseResponse = true
			case "request-400":
				io.badRequest = true
			case "post-read-failure":
				io.readAfterFail = true
			case "toctou-lost-update":
				io.beforeSave = external
				want = "observed"
			}
			if state := p0ProxyGuardAttempt(io, raw, target); state != want || io.saves != saves {
				t.Fatalf("state=%s saves=%d expected %s/%d", state, io.saves, want, saves)
			}
			if mode == "lost-response-after-commit" && p0ProxyBindingStored(t, "codex").AccountProxies[target] != "http://127.0.0.1:19401" {
				t.Fatal("response-loss test must actually commit before losing response")
			}
			if mode == "toctou-lost-update" {
				if externalWrites != 1 || p0ProxyBindingStored(t, "codex").AccountProxies[sibling] != "http://127.0.0.1:19002" {
					t.Fatal("expected deterministic check-to-save lost update")
				}
				t.Log("NON-CAS: one external write after precheck was overwritten; public post-read still matched")
			}
		})
	}
}

func TestP0ProxyGuardClaudeClientSideEffects(t *testing.T) {
	for _, mode := range []string{"managed-http", "user-env", "socks", "invalid-settings"} {
		t.Run(mode, func(t *testing.T) {
			p0ProxyGuardSeed(t, "claude", false)
			settingsPath := filepath.Join(os.Getenv("CLAUDE_CONFIG_DIR"), "settings.json")
			recordPath := filepath.Join(filepath.Dir(provider.Path()), "claude-proxy-env.json")
			env := map[string]string{"KEEP_P0": "unchanged", "HTTPS_PROXY": "http://127.0.0.1:19001", "HTTP_PROXY": "http://127.0.0.1:19001"}
			record := map[string]string{"HTTPS_PROXY": env["HTTPS_PROXY"], "HTTP_PROXY": env["HTTP_PROXY"]}
			if mode == "user-env" {
				env["HTTPS_PROXY"] = "http://127.0.0.1:19499"
				record = map[string]string{}
			}
			p0ProxyBindingWrite(t, settingsPath, map[string]any{"env": env, "p0Unrelated": true})
			p0ProxyBindingWrite(t, recordPath, record)
			if mode == "invalid-settings" {
				if err := os.WriteFile(settingsPath, []byte("{not-json"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			beforeSettings, err := os.ReadFile(settingsPath)
			if err != nil {
				t.Fatal(err)
			}
			beforeRecord, err := os.ReadFile(recordPath)
			if err != nil {
				t.Fatal(err)
			}
			public := p0ProxyDTORead(t, "claude")
			var account providerJSON
			_ = json.Unmarshal(p0ProxyDTOReadRaw(t, "claude"), &account)
			target := ""
			for _, login := range account.Account.Logins {
				if login.Active {
					target = login.User
					break
				}
			}
			if target == "" {
				t.Fatal("fixture has no active Claude login")
			}
			proxy := "http://127.0.0.1:19401"
			if mode == "socks" {
				proxy = "socks5://127.0.0.1:19401"
			}
			p0ProxyBindingSave(t, p0ProxyDTOForm(public, target, proxy), http.StatusOK)
			if p0ProxyBindingPublicReadback(t, "claude")[target] != proxy {
				t.Fatal("provider map not saved")
			}
			afterSettings, err := os.ReadFile(settingsPath)
			if err != nil {
				t.Fatal(err)
			}
			if mode == "invalid-settings" || mode == "user-env" {
				if !bytes.Equal(beforeSettings, afterSettings) {
					t.Fatal("user-owned/invalid settings unexpectedly overwritten")
				}
				if mode == "invalid-settings" {
					rec, err := os.ReadFile(recordPath)
					if err != nil || !bytes.Equal(beforeRecord, rec) {
						t.Fatal("failed settings write should not rewrite ownership record")
					}
				} else if _, err := os.Stat(recordPath); !os.IsNotExist(err) {
					t.Fatal("user-owned proxy should not acquire a Magpie ownership record")
				}
				t.Log("LIMIT: save 200 + provider readback does not establish Claude Code native-session route")
				return
			}
			var out struct {
				Env       map[string]string `json:"env"`
				Unrelated bool              `json:"p0Unrelated"`
			}
			if json.Unmarshal(afterSettings, &out) != nil || out.Env["KEEP_P0"] != "unchanged" || !out.Unrelated {
				t.Fatal("unrelated Claude settings changed")
			}
			if mode == "socks" {
				if out.Env["HTTPS_PROXY"] != "" || out.Env["HTTP_PROXY"] != "" {
					t.Fatal("SOCKS must not be written to Claude Code HTTP env")
				}
				if _, err := os.Stat(recordPath); !os.IsNotExist(err) {
					t.Fatal("owned proxy record should be removed for unsupported SOCKS env")
				}
			} else {
				var rec map[string]string
				b, err := os.ReadFile(recordPath)
				if err != nil || json.Unmarshal(b, &rec) != nil || rec["HTTPS_PROXY"] != proxy || out.Env["HTTPS_PROXY"] != proxy || out.Env["HTTP_PROXY"] != proxy || out.Env["NO_PROXY"] != "localhost,127.0.0.1,::1" {
					t.Fatal("managed env + ownership record did not follow saved proxy")
				}
			}
		})
	}
}
