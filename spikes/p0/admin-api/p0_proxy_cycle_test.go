package gui

// Throwaway fixed-source experiment. Only the public DTO supplies the form.
// The setup and independent storage/choice checks have test-only access.
import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/yetone/magpie/internal/plugin"
	"github.com/yetone/magpie/internal/provider"
)

const p0CyclePlugin = "p0-mixed"
const p0CycleBase = "http://127.0.0.1:19700"

func p0CycleDiscovery(t *testing.T, id string) {
	t.Helper()
	dir := filepath.Dir(provider.Path())
	if id == "gemini" {
		path := filepath.Join(dir, "logins.json")
		data, err := os.ReadFile(path)
		var rows []map[string]any
		if err != nil || json.Unmarshal(data, &rows) != nil {
			t.Fatal("cannot read synthetic login rows")
		}
		for _, suffix := range []string{"a", "b"} {
			rows = append(rows, map[string]any{
				"agent": id, "user": "p0-gemini-" + suffix + "@example.invalid",
				"on": true, "seen": time.Now(), "auth": map[string]string{"refresh_token": "p0-cycle-canary-" + suffix},
			})
		}
		p0ProxyBindingWrite(t, path, rows)
	} else {
		// Upstream GUI test seam. No external plugin or host is installed or run.
		// Empty MAGPIE_BUN triggers an automatic download attempt. Point any
		// background list refresh at a nonexistent test-local executable.
		t.Setenv("MAGPIE_BUN", filepath.Join(t.TempDir(), "no-host"))
		p0ProxyBindingWrite(t, filepath.Join(dir, "plugins.json"), map[string]any{"plugins": []map[string]string{{"spec": id}}})
		p0ProxyBindingWrite(t, plugin.AuthPath(), map[string]any{
			id:        map[string]string{"type": "oauth", "accountId": "p0-oauth@example.invalid", "refresh": "p0-cycle-canary-oauth"},
			id + "#1": map[string]string{"type": "api", "accountId": "p0-key@example.invalid", "key": "p0-cycle-canary-api"},
		})
		plugin.UseCached([]plugin.Provider{{ID: id, Spec: id, Name: "P0 Mixed",
			Methods: []plugin.Method{{Type: "oauth"}, {Type: "api"}},
			Models:  []plugin.Model{{ID: "p0-cycle-model", Name: "P0 Cycle", Tag: "listed"}},
		}})
		t.Cleanup(func() { plugin.UseCached(nil) })
	}
	provider.ForgetAccounts()
	p := p0ProxyBindingFind(t, id)
	if p.Account == nil || p.IsPlugin() != (id == p0CyclePlugin) {
		t.Fatal("wrong subscription discovery path")
	}
}

func p0CycleSeed(t *testing.T, kind string) provider.Provider {
	t.Helper()
	var p provider.Provider
	switch kind {
	case "codex", "claude":
		p = p0ProxyGuardSeed(t, kind, true)
	case "claude-isolated":
		p, _, _ = p0ProxyIsolatedSeed(t, true)
	case p0ProxyBindingAPI:
		p0ProxyBindingSetup(t)
		p0ProxyDTOSeedList(t, kind, "p0-model-a", "p0-model-b")
		p = p0ProxyBindingStored(t, kind)
		p.Models = []string{"p0-model-a"}
		direct := "direct"
		if err := provider.SetModelPrefs(kind, map[string]provider.ModelPref{"p0-model-a": {Proxy: &direct}}); err != nil {
			t.Fatal(err)
		}
	default:
		p0ProxyBindingSetup(t)
		p0CycleDiscovery(t, kind)
		p0ProxyDTOSeedList(t, kind, "p0-cycle-model")
		p = provider.Provider{ID: kind, Name: "P0 Cycle", Routing: provider.Rotate, Unlisted: true, Fallback: []string{"p0-fallback"}}
	}
	p.Proxy, p.AccountProxies, p.MaxRPM, p.Off = p0CycleBase, nil, 37, false
	if err := provider.Save(p); err != nil {
		t.Fatal(err)
	}
	seed := p0ProxyBindingStored(t, p.ID)
	if len(seed.AccountProxies) != 0 || seed.Proxy != p0CycleBase || seed.MaxRPM != 37 || seed.Off || len(seed.Fallback) == 0 || !seed.Unlisted {
		t.Fatal("incomplete synthetic baseline")
	}
	if kind == p0ProxyBindingAPI && !reflect.DeepEqual(seed.Models, []string{"p0-model-a"}) {
		t.Fatal("explicit model pick missing")
	}
	return seed
}

// Both a plugin API account and a plugin OAuth account use public login
// identities. Only the standalone key provider supplies bindable KeyIDs.
func p0CycleIDs(t *testing.T, raw []byte) []string {
	t.Helper()
	var p providerJSON
	if json.Unmarshal(raw, &p) != nil || strings.Contains(string(raw), "p0-cycle-canary-") {
		t.Fatal("invalid or unredacted public fixture")
	}
	var ids []string
	if p.ID == p0ProxyBindingAPI {
		if p.Account != nil || len(p.KeyList) != 3 || p.KeyList[2].On {
			t.Fatal("expected two on keys and one disabled sibling")
		}
		for _, k := range p.KeyList {
			if k.On {
				ids = append(ids, k.ID)
			}
		}
	} else {
		if p.Account == nil {
			t.Fatal("missing public subscription")
		}
		for _, l := range p.Account.Logins {
			if l.Lapsed != "" || !l.On {
				t.Fatal("fixture login unavailable")
			}
			ids = append(ids, strings.ToLower(strings.TrimSpace(l.User)))
		}
	}
	count := 2
	if p.Isolated {
		count = 1
	}
	if len(ids) != count || ids[0] == "" || (count == 2 && (ids[1] == "" || ids[0] == ids[1])) {
		t.Fatal("missing or ambiguous public fixture identities")
	}
	return ids
}

func p0CycleChoice(t *testing.T, want provider.Provider, ids []string) {
	t.Helper()
	for i, user := range ids {
		expected := want.AccountProxies[user]
		if expected == "" {
			expected = p0CycleBase
		}
		switch want.ID {
		case p0ProxyBindingAPI:
			key := p0ProxyBindingSecrets[i] // independent synthetic oracle only
			p := p0ProxyBindingFind(t, want.ID).WithKey(provider.KeyAccount{Key: key})
			if provider.KeyID(key) != user || p.ProxyChoice() != expected ||
				p.ProxyChoiceFor("p0-model-b") != expected || p.ProxyChoiceFor("p0-model-a") != "direct" {
				t.Fatal("key choice or model override changed")
			}
		case p0CyclePlugin:
			handle := want.ID
			if user == "p0-key@example.invalid" {
				handle += "#1"
			} else if user != "p0-oauth@example.invalid" {
				t.Fatal("unexpected plugin identity")
			}
			if plugin.ProxyFor(want.ID, handle) != expected {
				t.Fatal("plugin handle resolved to wrong proxy")
			}
		default:
			if provider.ProxyOfLogin(want.ID, user) != expected {
				t.Fatal("wrong login proxy choice")
			}
		}
	}
}

func p0CycleClaudeEnv(t *testing.T, raw []byte, want provider.Provider, path string) {
	t.Helper()
	var public providerJSON
	if json.Unmarshal(raw, &public) != nil || public.Account == nil || public.Isolated {
		t.Fatal("missing ordinary Claude account")
	}
	var active string
	for _, login := range public.Account.Logins {
		if login.Active {
			if active != "" {
				t.Fatal("multiple active CLI accounts")
			}
			active = strings.ToLower(strings.TrimSpace(login.User))
		}
	}
	var out struct {
		Env map[string]string `json:"env"`
	}
	if active == "" || json.Unmarshal(p0ProxyIsolatedReadFile(t, path).data, &out) != nil || out.Env["KEEP_P0_E"] != "unchanged" {
		t.Fatal("missing CLI identity or unrelated client setting")
	}
	record := p0ProxyIsolatedReadFile(t, filepath.Join(filepath.Dir(provider.Path()), "claude-proxy-env.json"))
	if len(want.AccountProxies) == 0 {
		// The gateway still selects the provider proxy. The CLI loses the
		// managed variables entirely when the last account override goes away.
		for _, key := range []string{"HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"} {
			if _, present := out.Env[key]; present {
				t.Fatal("managed variable survived last unbind")
			}
		}
		if record.exists {
			t.Fatal("ownership record survived last unbind")
		}
		return
	}
	expected := want.AccountProxies[active]
	if expected == "" {
		expected = p0CycleBase
	}
	var owned map[string]string
	if json.Unmarshal(record.data, &owned) != nil || owned["HTTP_PROXY"] != expected || owned["HTTPS_PROXY"] != expected ||
		out.Env["HTTP_PROXY"] != expected || out.Env["HTTPS_PROXY"] != expected {
		t.Fatal("managed Claude client environment did not track the active CLI account")
	}
}

var p0CycleKinds = []string{"codex", "claude", "claude-isolated", "gemini", p0ProxyBindingAPI, p0CyclePlugin}

func p0CycleForm(t *testing.T, raw []byte, target, value string) map[string]any {
	t.Helper()
	var dto p0ProxyDTO
	var public providerJSON
	if json.Unmarshal(raw, &dto) != nil || json.Unmarshal(raw, &public) != nil {
		t.Fatal("invalid public DTO")
	}
	form := p0ProxyDTOForm(dto, target, value)
	form["pinUpstream"], form["unredacted"] = public.PinUpstream, public.Unredacted
	form["countFree"], form["billing"] = public.CountFree, public.Billing
	if value == "" {
		delete(form["accountProxies"].(map[string]string), target)
	}
	body := string(p0ProxyBindingJSON(t, form))
	p0ProxyBindingNoSecrets(t, body)
	if strings.Contains(body, "p0-cycle-canary-") {
		t.Fatal("payload includes fixture secret")
	}
	return form
}

func TestP0ProxyCyclePublicEdits(t *testing.T) {
	for _, kind := range p0CycleKinds {
		t.Run(kind, func(t *testing.T) {
			want := p0CycleSeed(t, kind)
			client := map[string]p0ProxyIsolatedFile{}
			var managed string
			if kind == "claude" {
				managed = p0ProxyIsolatedFiles(t, "owned")[0]
			}
			if kind == "claude-isolated" {
				for _, path := range append(p0ProxyIsolatedFiles(t, "owned"), p0ProxyIsolatedIdentityFiles()...) {
					client[path] = p0ProxyIsolatedReadFile(t, path)
				}
			}
			raw := p0ProxyDTOReadRaw(t, want.ID)
			ids := p0CycleIDs(t, raw)
			var baseline map[string]json.RawMessage
			if json.Unmarshal(raw, &baseline) != nil || baseline["accountProxies"] != nil {
				t.Fatal("expected omitted map before first bind")
			}
			p0CycleChoice(t, want, ids)
			want.AccountProxies = map[string]string{}
			for _, step := range []struct {
				name  string
				index int
				proxy string
			}{
				{"bind-A", 0, "http://127.0.0.1:19701"}, {"bind-B", 1, "http://127.0.0.1:19702"},
				{"rebind-A", 0, "http://127.0.0.1:19703"}, {"rebind-B", 1, "http://127.0.0.1:19704"},
				{"unbind-A", 0, ""}, {"unbind-B", 1, ""},
			} {
				if step.index >= len(ids) {
					continue
				}
				t.Log(step.name)
				target := ids[step.index]
				form := p0CycleForm(t, raw, target, step.proxy)
				if step.proxy == "" {
					delete(want.AccountProxies, target)
				} else {
					want.AccountProxies[target] = step.proxy
				}
				response := p0ProxyBindingSave(t, form, http.StatusOK)
				if strings.Contains(response, "p0-cycle-canary-") {
					t.Fatal("save disclosed fixture secret")
				}
				raw = p0ProxyDTOReadRaw(t, want.ID)
				if !reflect.DeepEqual(ids, p0CycleIDs(t, raw)) {
					t.Fatal("public identities changed")
				}
				if len(want.AccountProxies) == 0 {
					delete(baseline, "accountProxies")
				} else {
					baseline["accountProxies"] = p0ProxyBindingJSON(t, want.AccountProxies)
				}
				expected := p0ProxyScopeSnapshot(t, p0ProxyBindingJSON(t, baseline))
				if !p0ProxyGuardJSONEqual(expected, p0ProxyScopeSnapshot(t, raw)) {
					t.Fatal("public snapshot differs beyond intended proxy edit")
				}
				p0ProxyBindingEqual(t, want, p0ProxyBindingStored(t, want.ID))
				p0CycleChoice(t, want, ids)
				if managed != "" {
					p0CycleClaudeEnv(t, raw, want, managed)
				}
				for path, before := range client {
					p0ProxyIsolatedAssertFile(t, path, before)
				}
				if t.Failed() {
					t.FailNow()
				}
			}
		})
	}
}

// Model a reviewed restore with a fresh read. A later concurrent write can
// still be lost between this check and the handler dispatch (P0-C).
func p0CycleRestore(ops *p0ProxyGuardIO, reviewed []byte, target, last, original string) string {
	t := ops.t
	t.Helper()
	now := p0ProxyDTOReadRaw(t, ops.id)
	if !p0ProxyGuardJSONEqual(p0ProxyScopeSnapshot(t, reviewed), p0ProxyScopeSnapshot(t, now)) {
		return "conflict"
	}
	var dto p0ProxyDTO
	if json.Unmarshal(now, &dto) != nil || last == "" || dto.AccountProxies[target] != last {
		return "conflict"
	}
	selectable := false
	for _, user := range p0CycleIDs(t, now) {
		if user == target {
			selectable = true
		}
	}
	if !selectable {
		return "conflict"
	}

	// Build the expected public result independently of the submitted form.
	var expected map[string]json.RawMessage
	if err := json.Unmarshal(now, &expected); err != nil {
		t.Fatal(err)
	}
	if original == "" {
		delete(dto.AccountProxies, target)
	} else {
		dto.AccountProxies[target] = original
	}
	if len(dto.AccountProxies) == 0 {
		delete(expected, "accountProxies")
	} else {
		expected["accountProxies"] = p0ProxyBindingJSON(t, dto.AccountProxies)
	}
	w, err := ops.save(p0CycleForm(t, now, target, original))
	if err != nil {
		return "unknown"
	}
	if strings.Contains(w.Body.String(), "p0-cycle-canary-") {
		t.Fatal("restore disclosed fixture secret")
	}
	if w.Code != http.StatusOK || ops.readAfterFail {
		return "unknown"
	}
	after := p0ProxyDTOReadRaw(t, ops.id)
	if !p0ProxyGuardJSONEqual(p0ProxyScopeSnapshot(t, p0ProxyBindingJSON(t, expected)), p0ProxyScopeSnapshot(t, after)) {
		return "unknown"
	}
	return "config-observed/health-unverified"
}

func TestP0ProxyCycleRestore(t *testing.T) {
	const old = "http://127.0.0.1:19721"
	const last = "http://127.0.0.1:19722"
	const external = "http://127.0.0.1:19723"
	for _, kind := range p0CycleKinds {
		t.Run(kind, func(t *testing.T) {
			want := p0CycleSeed(t, kind)
			ids := p0CycleIDs(t, p0ProxyDTOReadRaw(t, want.ID))
			target := ids[0]
			want.AccountProxies = map[string]string{target: old}
			if len(ids) == 2 {
				want.AccountProxies[ids[1]] = "http://127.0.0.1:19724"
			}
			if err := provider.Save(want); err != nil {
				t.Fatal(err)
			}
			read := func() []byte {
				t.Helper()
				raw := p0ProxyDTOReadRaw(t, want.ID)
				var dto p0ProxyDTO
				if json.Unmarshal(raw, &dto) != nil || !reflect.DeepEqual(ids, p0CycleIDs(t, raw)) || !reflect.DeepEqual(dto.AccountProxies, want.AccountProxies) {
					t.Fatal("unexpected public restoration state")
				}
				p0ProxyBindingEqual(t, want, p0ProxyBindingStored(t, want.ID))
				p0CycleChoice(t, want, ids)
				return raw
			}
			baseline := read()
			var original p0ProxyDTO
			if json.Unmarshal(baseline, &original) != nil || original.AccountProxies[target] != old {
				t.Fatal("missing original proxy")
			}
			write := func(raw []byte, value string) []byte {
				t.Helper()
				response := p0ProxyBindingSave(t, p0CycleForm(t, raw, target, value), http.StatusOK)
				if strings.Contains(response, "p0-cycle-canary-") {
					t.Fatal("save disclosed fixture secret")
				}
				want.AccountProxies[target] = value
				return read()
			}
			// Rebinding must not replace the original pre-plugin value.
			bound := write(baseline, "http://127.0.0.1:19725")
			reviewed := write(bound, last)
			ops := &p0ProxyGuardIO{t: t, id: want.ID}
			if p0CycleRestore(ops, reviewed, target, last, original.AccountProxies[target]) != "config-observed/health-unverified" || ops.saves != 1 {
				t.Fatal("expected exactly one restore")
			}
			want.AccountProxies[target] = old
			restored := read()
			if !p0ProxyGuardJSONEqual(p0ProxyScopeSnapshot(t, baseline), p0ProxyScopeSnapshot(t, restored)) {
				t.Fatal("restore did not recover original public snapshot")
			}
			reviewed = write(restored, last)
			changed := write(reviewed, external) // independent edit via the same real handler
			for _, snapshot := range [][]byte{reviewed, changed} {
				ops := &p0ProxyGuardIO{t: t, id: want.ID}
				if p0CycleRestore(ops, snapshot, target, last, original.AccountProxies[target]) != "conflict" || ops.saves != 0 {
					t.Fatal("must leave external edit untouched")
				}
				read()
			}
		})
	}
}

// Model restoration to inheritance on one known Codex fixture. Each case
// gets a separate HOME and counts only the reviewed restore's dispatches.
func TestP0ProxyCycleRestoreBoundaries(t *testing.T) {
	const last = "http://127.0.0.1:19731"
	const other = "http://127.0.0.1:19732"
	for _, tc := range []struct {
		name, state string
		saves       int
	}{
		{"inherit", "config-observed/health-unverified", 1},
		{"sibling-before-review-confirmation", "conflict", 0},
		{"lost-response", "unknown", 1},
		{"unavailable-readback", "unknown", 1},
		{"external-after-save", "unknown", 1},
		{"rejected-save", "unknown", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			want := p0CycleSeed(t, "codex")
			raw := p0ProxyDTOReadRaw(t, want.ID)
			ids := p0CycleIDs(t, raw)
			target, sibling := ids[0], ids[1]
			edit := func(user, value string) {
				t.Helper()
				current := p0ProxyDTOReadRaw(t, want.ID)
				p0ProxyBindingSave(t, p0CycleForm(t, current, user, value), http.StatusOK)
			}
			edit(target, last)
			reviewed := p0ProxyDTOReadRaw(t, want.ID)
			ops := &p0ProxyGuardIO{t: t, id: want.ID}
			want.AccountProxies = map[string]string{}
			switch tc.name {
			case "sibling-before-review-confirmation":
				edit(sibling, other)
				want.AccountProxies[target], want.AccountProxies[sibling] = last, other
			case "lost-response":
				ops.loseResponse = true
			case "unavailable-readback":
				ops.readAfterFail = true
			case "external-after-save":
				ops.afterSave = func() { edit(target, other) }
				want.AccountProxies[target] = other
			case "rejected-save":
				ops.badRequest = true
				want.AccountProxies[target] = last
			}
			got := p0CycleRestore(ops, reviewed, target, last, "")
			if got != tc.state || ops.saves != tc.saves {
				t.Fatalf("restore returned %s with %d saves, want %s with %d", got, ops.saves, tc.state, tc.saves)
			}
			// This test-only oracle can see the result even when the caller cannot.
			p0ProxyBindingEqual(t, want, p0ProxyBindingStored(t, want.ID))
			p0CycleChoice(t, want, ids)
		})
	}
}

// Switching is a separate stock action. No proxy form is submitted between
// switches. Keep even the optional Codex process lookup off the real machine.
func TestP0ProxyCycleSwitch(t *testing.T) {
	for _, id := range []string{"codex", "claude", "gemini", p0ProxyBindingAPI, p0CyclePlugin} {
		t.Run(id, func(t *testing.T) {
			t.Setenv("PATH", t.TempDir())
			seed := p0CycleSeed(t, id)
			ids := p0CycleIDs(t, p0ProxyDTOReadRaw(t, id))
			if len(ids) != 2 {
				t.Fatal("switch needs two synthetic identities")
			}
			seed.RestartApp = false
			if id == "claude" {
				p0ProxyIsolatedFiles(t, "owned")
			}
			seed.AccountProxies = map[string]string{ids[0]: "http://127.0.0.1:19711", ids[1]: "http://127.0.0.1:19712"}
			if err := provider.Save(seed); err != nil {
				t.Fatal(err)
			}
			check := func(target string) {
				t.Helper()
				raw := p0ProxyDTOReadRaw(t, id)
				p0CycleIDs(t, raw)
				var p providerJSON
				if json.Unmarshal(raw, &p) != nil || !reflect.DeepEqual(p.AccountProxies, seed.AccountProxies) ||
					!reflect.DeepEqual(p0ProxyBindingStored(t, id).AccountProxies, seed.AccountProxies) {
					t.Fatal("switch changed the binding map")
				}
				var active []string
				if p.Account != nil {
					for _, l := range p.Account.Logins {
						if l.Active {
							active = append(active, strings.ToLower(strings.TrimSpace(l.User)))
						}
					}
				} else {
					for _, k := range p.KeyList {
						if k.Active {
							active = append(active, k.ID)
						}
					}
				}
				if len(active) != 1 || active[0] != target {
					t.Fatal("public active identity did not follow selection")
				}
				resolved := p0ProxyBindingFind(t, id)
				if resolved.ProxyChoice() != seed.AccountProxies[target] {
					t.Fatal("current provider chose the wrong account proxy")
				}
				p0CycleChoice(t, seed, ids)
				if id == "claude" {
					p0CycleClaudeEnv(t, raw, seed, filepath.Join(os.Getenv("CLAUDE_CONFIG_DIR"), "settings.json"))
				}
			}
			check(ids[0])
			if id == "claude" {
				// A saved row alone cannot establish a file-backed sign-in on macOS.
				dir := filepath.Dir(provider.Path())
				data, err := os.ReadFile(filepath.Join(dir, "logins.json"))
				var rows []map[string]json.RawMessage
				if err != nil || json.Unmarshal(data, &rows) != nil {
					t.Fatal("missing synthetic login fixture")
				}
				for _, row := range rows {
					var user string
					if string(row["agent"]) != `"claude"` || json.Unmarshal(row["user"], &user) != nil || user != ids[1] {
						continue
					}
					sum := sha256.Sum256([]byte(user))
					home := filepath.Join(dir, "claude-accounts", fmt.Sprintf("%x", sum[:8]))
					p0ProxyBindingWrite(t, filepath.Join(home, ".credentials.json"), row["auth"])
					p0ProxyBindingWrite(t, filepath.Join(home, ".claude.json"), map[string]any{"oauthAccount": row["profile"]})
				}
			}
			for _, target := range []string{ids[1], ids[0]} {
				path, body := "/login/switch", map[string]string{"agent": id, "user": target}
				if id == p0ProxyBindingAPI {
					path, body = "/keys/use", map[string]string{"id": id, "ref": target}
				}
				w := adminDo(t, http.MethodPost, path, string(p0ProxyBindingJSON(t, body)))
				p0ProxyBindingNoSecrets(t, w.Body.String())
				if strings.Contains(w.Body.String(), "p0-cycle-canary-") {
					t.Fatal("switch disclosed fixture secret")
				}
				if id == "claude" && target == ids[0] && runtime.GOOS == "darwin" {
					// Only B had a separate account directory. Keep the keychain
					// disabled. Verify the refusal leaves B selected and routed.
					if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "MAGPIE_NO_KEYCHAIN") {
						t.Fatalf("expected refusal on return to CLI-only A, got %d", w.Code)
					}
					check(ids[1])
					t.Log("LIMIT: A to B succeeded, return to A refused, active B and both proxies verified")
					continue
				}
				if w.Code != http.StatusOK {
					t.Fatalf("unexpected switch response (status %d)", w.Code)
				}
				check(target)
			}
		})
	}
}
