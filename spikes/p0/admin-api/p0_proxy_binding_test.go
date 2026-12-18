package gui

// Throwaway overlay for magpie d4ac6cbf, not a production adapter.
// The enclosing gui TestMain isolates HOME, disables real CLI/keychain tools,
// and installs testenv.Offline before these tests run. Each fixture then uses
// sandboxHome again. No test starts the product or a listening HTTP server.

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/yetone/magpie/internal/provider"
)

const p0ProxyBindingAPI = "p0-proxy-api"

var p0ProxyBindingSecrets = []string{
	"sk-p0-canary-api-first-0123456789abcdef",
	"sk-p0-canary-api-second-0123456789abcdef",
	"sk-p0-canary-api-disabled-0123456789abcdef",
	"p0-canary-codex-refresh-a-0123456789abcdef",
	"p0-canary-codex-refresh-b-0123456789abcdef",
	"p0-canary-claude-access-a-0123456789abcdef",
	"p0-canary-claude-access-b-0123456789abcdef",
	"p0-canary-claude-refresh-a-0123456789abcdef",
	"p0-canary-claude-refresh-b-0123456789abcdef",
	"p0-canary-gemini-refresh-a-0123456789abcdef",
	"p0-canary-gemini-refresh-b-0123456789abcdef",
	"p0-canary-gemini-refresh-duplicate-0123456789abcdef",
	"sk-p0-canary-key-rotated-0123456789abcdef",
	"sk-p0-canary-preset-first-0123456789abcdef",
	"sk-p0-canary-preset-second-0123456789abcdef",
	"sk-p0-canary-preset-disabled-0123456789abcdef",
	"p0-canary-claude-access-c-0123456789abcdef",
	"p0-canary-claude-refresh-c-0123456789abcdef",
	"p0-canary-copilot-github-0123456789abcdef",
	"p0-canary-copilot-ghe-a-0123456789abcdef",
	"p0-canary-copilot-ghe-b-0123456789abcdef",
	"p0-canary-copilot-sibling-0123456789abcdef",
	"p0-canary-chatgpt-ws1-access-0123456789abcdef",
	"p0-canary-chatgpt-ws1-refresh-0123456789abcdef",
	"p0-canary-chatgpt-ws2-access-0123456789abcdef",
	"p0-canary-chatgpt-ws2-refresh-0123456789abcdef",
	"p0-canary-chatgpt-sibling-access-0123456789abcdef",
	"p0-canary-chatgpt-sibling-refresh-0123456789abcdef",
}

func p0ProxyBindingJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func p0ProxyBindingWrite(t *testing.T, path string, v any) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, p0ProxyBindingJSON(t, v), 0o600); err != nil {
		t.Fatal(err)
	}
}

func p0ProxyBindingNoSecrets(t *testing.T, body string) {
	t.Helper()
	for i, secret := range p0ProxyBindingSecrets {
		if strings.Contains(body, secret) {
			t.Fatalf("response exposed synthetic secret number %d", i)
		}
	}
}

func p0ProxyBindingFind(t *testing.T, id string) provider.Provider {
	t.Helper()
	p, err := provider.Find(id)
	if err != nil {
		t.Fatal(err)
	}
	return *p
}

func p0ProxyBindingStored(t *testing.T, id string) provider.Provider {
	t.Helper()
	ps, err := provider.Stored()
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range ps {
		if p.ID == id {
			return p
		}
	}
	t.Fatalf("synthetic provider %s absent from isolated storage", id)
	return provider.Provider{}
}

func p0ProxyBindingEqual(t *testing.T, want, got provider.Provider) {
	t.Helper()
	// JSON covers every persisted field, including keys; don't print contents
	// on failure, even though the credentials in this fixture are all fake.
	var a, b map[string]json.RawMessage
	_ = json.Unmarshal(p0ProxyBindingJSON(t, want), &a)
	_ = json.Unmarshal(p0ProxyBindingJSON(t, got), &b)
	// Provider.Edited is an upstream audit timestamp. A successful proxy-only
	// save advances it, so it is intentionally excluded from state-preservation
	// comparisons while every other persisted field remains strict.
	delete(a, "edited")
	delete(b, "edited")
	for key, value := range a {
		if !reflect.DeepEqual(value, b[key]) {
			t.Errorf("persisted field %s changed unexpectedly", key)
		}
	}
	for key := range b {
		if _, ok := a[key]; !ok {
			t.Errorf("persisted field %s unexpectedly appeared", key)
		}
	}
}

func p0ProxyBindingSetup(t *testing.T) {
	t.Helper()
	home := sandboxHome(t)
	t.Setenv("MAGPIE_NO_KEYCHAIN", "1")
	t.Setenv("CODEX_HOME", filepath.Join(home, ".codex"))
	t.Setenv("CLAUDE_CONFIG_DIR", filepath.Join(home, ".claude"))
	provider.ForgetAccounts()
	t.Cleanup(provider.ForgetAccounts)
	// Verify the upstream TestMain's no-public-network guard before any
	// fixture account is visible. Cancelled context keeps this probe inert
	// even if the guard is absent; then the test fails rather than continuing.
	tr, ok := http.DefaultTransport.(*http.Transport)
	if !ok || tr.DialContext == nil {
		t.Fatal("upstream testenv.Offline transport is unavailable")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	conn, err := tr.DialContext(ctx, "tcp", "192.0.2.1:443")
	if conn != nil {
		_ = conn.Close()
	}
	if err == nil || !strings.Contains(err.Error(), "tests stay off the network") {
		t.Fatal("upstream TestMain did not install the expected offline guard")
	}
	jwt := func(v any) string {
		return "e30." + base64.RawURLEncoding.EncodeToString(p0ProxyBindingJSON(t, v)) + ".p0-not-a-signature"
	}
	codexAuth := func(letter string, refresh string) map[string]any {
		return map[string]any{"auth_mode": "chatgpt", "tokens": map[string]any{
			"id_token": jwt(map[string]any{"email": "p0-codex-" + letter + "@example.invalid", "https://api.openai.com/auth": map[string]any{
				"chatgpt_plan_type": "plus", "chatgpt_account_id": "p0-codex-account-" + letter,
			}}),
			"access_token":  jwt(map[string]any{"exp": time.Now().Add(24 * time.Hour).Unix(), "sub": "p0-codex-" + letter}),
			"refresh_token": refresh, "account_id": "p0-codex-account-" + letter,
		}}
	}
	claudeAuth := func(letter string, access, refresh string) map[string]any {
		return map[string]any{"claudeAiOauth": map[string]any{
			"accessToken": access, "refreshToken": refresh,
			"expiresAt": time.Now().Add(24 * time.Hour).UnixMilli(), "subscriptionType": "pro",
		}}
	}
	profile := func(letter string) map[string]string {
		return map[string]string{"emailAddress": "p0-claude-" + letter + "@example.invalid", "accountUuid": "p0-claude-account-" + letter}
	}
	ca := codexAuth("a", p0ProxyBindingSecrets[3])
	cb := codexAuth("b", p0ProxyBindingSecrets[4])
	la := claudeAuth("a", p0ProxyBindingSecrets[5], p0ProxyBindingSecrets[7])
	lb := claudeAuth("b", p0ProxyBindingSecrets[6], p0ProxyBindingSecrets[8])
	p0ProxyBindingWrite(t, filepath.Join(home, ".codex", "auth.json"), ca)
	p0ProxyBindingWrite(t, filepath.Join(home, ".claude", ".credentials.json"), la)
	p0ProxyBindingWrite(t, filepath.Join(home, ".claude.json"), map[string]any{"oauthAccount": profile("a")})
	p0ProxyBindingWrite(t, filepath.Join(filepath.Dir(provider.Path()), "logins.json"), []map[string]any{
		{"agent": "codex", "user": "p0-codex-a@example.invalid", "plan": "plus", "on": true, "seen": time.Now(), "auth": ca},
		{"agent": "codex", "user": "p0-codex-b@example.invalid", "plan": "plus", "on": true, "seen": time.Now(), "auth": cb},
		{"agent": "claude", "user": "p0-claude-a@example.invalid", "plan": "pro", "on": true, "seen": time.Now(), "auth": la, "profile": profile("a")},
		{"agent": "claude", "user": "p0-claude-b@example.invalid", "plan": "pro", "on": true, "seen": time.Now(), "auth": lb, "profile": profile("b")},
	})
	provider.ForgetAccounts()
	for _, id := range []string{"codex", "claude", p0ProxyBindingAPI} {
		p := provider.Provider{
			ID: id, Name: "P0 named relay", Models: []string{"p0-model-a", "p0-model-b"},
			Fallback: []string{"p0-model-b"}, Unlisted: true, Off: true,
			Routing: provider.Rotate, Affinity: provider.AffinitySession, Sink: true,
			Proxy: "http://127.0.0.1:19000", AccountProxies: map[string]string{},
		}
		if id == p0ProxyBindingAPI {
			p.Chat, p.Responses = "https://p0.example.invalid/v1", "https://p0.example.invalid/v1/responses"
			p.Anthropic, p.Gemini = "https://p0.example.invalid/anthropic", "https://p0.example.invalid/gemini"
			p.Key, p.KeyName = p0ProxyBindingSecrets[0], "P0 first key"
			p.Keys = []provider.KeyAccount{{Key: p0ProxyBindingSecrets[1], Name: "P0 second key"}, {Key: p0ProxyBindingSecrets[2], Name: "P0 disabled key", Off: true}}
			p.Headers = map[string]string{"X-P0-Header": "p0-header-value"}
			for i := 0; i < 3; i++ {
				p.AccountProxies[provider.KeyID(p0ProxyBindingSecrets[i])] = "http://127.0.0.1:1900" + string(rune('1'+i))
			}
		} else {
			// Verify discovery first so a missing synthetic sign-in can't turn
			// this into a custom provider with an invented endpoint.
			if discovered := p0ProxyBindingFind(t, id); discovered.Account == nil {
				t.Fatalf("%s synthetic native account was not discovered", id)
			}
			p.AccountProxies["p0-"+id+"-a@example.invalid"] = "http://127.0.0.1:19001"
			p.AccountProxies["p0-"+id+"-b@example.invalid"] = "http://127.0.0.1:19002"
		}
		if err := provider.Save(p); err != nil {
			t.Fatalf("seed %s: %v", id, err)
		}
	}
}

// A deliberately small, fixture-specific editor form. This is neither the
// GET providers DTO nor a claim of a generic safe adapter. Omitted fields
// retain their upstream handler-specific semantics, tested by whole-storage
// comparison below. Secrets are deliberately never sent back.
func p0ProxyBindingForm(p provider.Provider, proxies map[string]string) map[string]any {
	return map[string]any{
		"id": p.ID, "name": p.Name, "chat": p.Chat, "responses": p.Responses,
		"anthropic": p.Anthropic, "gemini": p.Gemini, "models": p.Models,
		"fallback": p.Fallback, "unlisted": p.Unlisted, "headers": p.Headers,
		"accountProxies": proxies,
	}
}

func p0ProxyBindingSave(t *testing.T, body any, code int) string {
	t.Helper()
	w := adminDo(t, http.MethodPost, "/provider/save", string(p0ProxyBindingJSON(t, body)))
	p0ProxyBindingNoSecrets(t, w.Body.String())
	if w.Code != code {
		t.Fatalf("save status %d, want %d (response omitted to avoid secret logging)", w.Code, code)
	}
	return w.Body.String()
}

func p0ProxyBindingPublicReadback(t *testing.T, id string) map[string]string {
	t.Helper()
	w := adminDo(t, http.MethodGet, "/providers", "")
	if w.Code != http.StatusOK {
		t.Fatalf("public readback status %d", w.Code)
	}
	p0ProxyBindingNoSecrets(t, w.Body.String())
	var out struct {
		Providers []struct {
			ID             string            `json:"id"`
			AccountProxies map[string]string `json:"accountProxies"`
		} `json:"providers"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal("public readback was not valid providers JSON")
	}
	for _, p := range out.Providers {
		if p.ID == id {
			return p.AccountProxies
		}
	}
	t.Fatal("public readback omitted fixture provider")
	return nil
}

func TestP0ProxyBindingListIdentifiersWithoutSecrets(t *testing.T) {
	p0ProxyBindingSetup(t)
	w := adminDo(t, http.MethodGet, "/providers", "")
	if w.Code != http.StatusOK {
		t.Fatalf("providers status %d", w.Code)
	}
	p0ProxyBindingNoSecrets(t, w.Body.String())
	var out struct {
		Providers []struct {
			ID      string             `json:"id"`
			KeyList []provider.KeyInfo `json:"keyList"`
			Account *struct {
				Logins []provider.Login `json:"logins"`
			} `json:"account"`
		} `json:"providers"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, p := range out.Providers {
		switch p.ID {
		case "codex", "claude":
			if p.Account == nil {
				t.Fatalf("%s has no account DTO", p.ID)
			}
			users := map[string]bool{}
			for _, l := range p.Account.Logins {
				users[strings.ToLower(strings.TrimSpace(l.User))] = true
			}
			for _, letter := range []string{"a", "b"} {
				if !users["p0-"+p.ID+"-"+letter+"@example.invalid"] {
					t.Errorf("%s list missing synthetic account %s", p.ID, letter)
				}
			}
		case p0ProxyBindingAPI:
			ids := map[string]bool{}
			for _, k := range p.KeyList {
				ids[k.ID] = true
			}
			for i := 0; i < 3; i++ {
				if !ids[provider.KeyID(p0ProxyBindingSecrets[i])] {
					t.Errorf("list missing synthetic key %d (including disabled keys)", i)
				}
			}
		default:
			continue
		}
		seen[p.ID] = true
	}
	for _, id := range []string{"codex", "claude", p0ProxyBindingAPI} {
		if !seen[id] {
			t.Errorf("GET providers omitted %s", id)
		}
	}
}

func TestP0ProxyBindingMinimalAPIKeySaveRejectedWithoutMutation(t *testing.T) {
	p0ProxyBindingSetup(t)
	before := p0ProxyBindingStored(t, p0ProxyBindingAPI)
	body := p0ProxyBindingSave(t, map[string]any{"id": p0ProxyBindingAPI, "accountProxies": map[string]string{
		provider.KeyID(p0ProxyBindingSecrets[0]): "http://127.0.0.1:19101",
	}}, http.StatusBadRequest)
	if !strings.Contains(body, "a provider needs a base URL") {
		t.Fatal("minimal custom-provider save failed for a reason other than the missing endpoint")
	}
	p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, p0ProxyBindingAPI))
}

// This passing test documents an UNSAFE boundary, not desired product
// behavior: subscription minimal saves accept the request but clear picks.
func TestP0ProxyBindingMinimalSubscriptionSaveIsNotSafePatch(t *testing.T) {
	for _, id := range []string{"codex", "claude"} {
		t.Run(id, func(t *testing.T) {
			p0ProxyBindingSetup(t)
			before := p0ProxyBindingStored(t, id)
			if len(before.Models) == 0 || len(before.Fallback) == 0 || !before.Unlisted {
				t.Fatal("fixture does not expose destructive omission")
			}
			proxies := map[string]string{"p0-" + id + "-a@example.invalid": "http://127.0.0.1:19101"}
			p0ProxyBindingSave(t, map[string]any{"id": id, "accountProxies": proxies}, http.StatusOK)
			after := p0ProxyBindingStored(t, id)
			if len(after.Models) != 0 || len(after.Fallback) != 0 || after.Unlisted {
				t.Fatal("upstream omission behavior changed; re-evaluate the P0 boundary")
			}
			if !reflect.DeepEqual(after.AccountProxies, proxies) {
				t.Fatal("minimal save did not replace account proxy map")
			}
			t.Log("UNSAFE: 200 accepted; omitted models/fallback/unlisted were cleared; sibling proxy was replaced")
		})
	}
}

func TestP0ProxyBindingExplicitFixtureFormPreservesStoredFields(t *testing.T) {
	for _, id := range []string{"codex", "claude", p0ProxyBindingAPI} {
		t.Run(id, func(t *testing.T) {
			p0ProxyBindingSetup(t)
			before := p0ProxyBindingStored(t, id)
			proxies := map[string]string{}
			for key, value := range before.AccountProxies {
				proxies[key] = value
			}
			target := "p0-" + id + "-a@example.invalid"
			if id == p0ProxyBindingAPI {
				target = provider.KeyID(p0ProxyBindingSecrets[0])
			}
			proxies[target] = "http://127.0.0.1:19101"
			p0ProxyBindingSave(t, p0ProxyBindingForm(before, proxies), http.StatusOK)
			before.AccountProxies = proxies
			p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, id))
			resolved := p0ProxyBindingFind(t, id)
			if resolved.AccountProxies[target] != proxies[target] {
				t.Fatal("readback did not resolve the changed binding")
			}
			if !reflect.DeepEqual(p0ProxyBindingPublicReadback(t, id), proxies) {
				t.Fatal("formal GET providers did not read back the complete expected proxy map")
			}
		})
	}
}

func TestP0ProxyBindingMapOmissionKeepsAndEmptyMapClears(t *testing.T) {
	for _, id := range []string{"codex", "claude", p0ProxyBindingAPI} {
		t.Run(id, func(t *testing.T) {
			p0ProxyBindingSetup(t)
			before := p0ProxyBindingStored(t, id)
			if len(before.AccountProxies) < 2 {
				t.Fatal("fixture needs sibling proxy bindings")
			}
			omitted := p0ProxyBindingForm(before, nil)
			delete(omitted, "accountProxies")
			p0ProxyBindingSave(t, omitted, http.StatusOK)
			p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, id))
			p0ProxyBindingSave(t, p0ProxyBindingForm(before, map[string]string{}), http.StatusOK)
			before.AccountProxies = nil
			p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, id))
		})
	}
}

// Two read-modify-write clients, even run sequentially here, have no CAS:
// each sends its stale whole map and the second undoes the first. A pass
// is evidence of a product integration LIMITATION, not a safety guarantee.
func TestP0ProxyBindingStaleClientsLoseUpdateBoundary(t *testing.T) {
	p0ProxyBindingSetup(t)
	clientA := p0ProxyBindingStored(t, p0ProxyBindingAPI)
	clientB := p0ProxyBindingStored(t, p0ProxyBindingAPI)
	first, second := provider.KeyID(p0ProxyBindingSecrets[0]), provider.KeyID(p0ProxyBindingSecrets[1])
	clientA.AccountProxies[first] = "http://127.0.0.1:19101"
	clientB.AccountProxies[second] = "http://127.0.0.1:19102"
	p0ProxyBindingSave(t, p0ProxyBindingForm(clientA, clientA.AccountProxies), http.StatusOK)
	afterA := p0ProxyBindingStored(t, p0ProxyBindingAPI)
	if afterA.AccountProxies[first] != "http://127.0.0.1:19101" {
		t.Fatal("client A did not establish its change")
	}
	p0ProxyBindingSave(t, p0ProxyBindingForm(clientB, clientB.AccountProxies), http.StatusOK)
	afterB := p0ProxyBindingStored(t, p0ProxyBindingAPI)
	if afterB.AccountProxies[first] != "http://127.0.0.1:19001" || afterB.AccountProxies[second] != "http://127.0.0.1:19102" {
		t.Fatal("stale-writer boundary changed; re-evaluate upstream concurrency semantics")
	}
	t.Log("UNSAFE: two successful writes; client B's stale map reverted client A's different-account change")
}
