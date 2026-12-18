package gui

// P0-D/Gemini THROWAWAY qualification only. The candidate is enabled for
// Gemini solely in this overlay. Accounts, proxy values and models are
// synthetic, and the upstream test environment blocks public networking.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/yetone/magpie/internal/catalog"
	"github.com/yetone/magpie/internal/provider"
)

const (
	p0ProxyGeminiA     = "p0-gemini-a@example.invalid"
	p0ProxyGeminiB     = "p0-gemini-b@example.invalid"
	p0ProxyGeminiModel = "p0-gemini-explicit-model"
)

type p0ProxyGeminiPublic struct {
	ID             string            `json:"id"`
	Chosen         []string          `json:"chosen"`
	AccountProxies map[string]string `json:"accountProxies"`
	Account        *struct {
		Agent  string `json:"agent"`
		Logins []struct {
			User   string `json:"user"`
			Lapsed string `json:"lapsed"`
		} `json:"logins"`
	} `json:"account"`
}

func p0ProxyGeminiSeed(t *testing.T, mode string) (provider.Provider, []byte, string, string) {
	t.Helper()
	p0ProxyBindingSetup(t)
	p0ProxyDTOSeedNativeCatalogs(t)

	auth := func(refresh string) map[string]string {
		return map[string]string{"refresh_token": refresh}
	}
	login := func(user, refresh string) map[string]any {
		return map[string]any{
			"agent": "gemini", "user": user, "plan": "synthetic",
			"seen": time.Now().UTC(), "on": true, "auth": auth(refresh),
			"project": "p0-gemini-synthetic-project",
		}
	}
	additions := []map[string]any{
		login(p0ProxyGeminiA, p0ProxyBindingSecrets[9]),
		login(p0ProxyGeminiB, p0ProxyBindingSecrets[10]),
	}
	switch mode {
	case "duplicate":
		additions = []map[string]any{
			login(p0ProxyGeminiA, p0ProxyBindingSecrets[9]),
			login(p0ProxyGeminiA, p0ProxyBindingSecrets[11]),
			login(p0ProxyGeminiB, p0ProxyBindingSecrets[10]),
		}
	case "lapsed":
		additions[0]["lapsed"] = "synthetic refresh refusal"
		additions[0]["refused"] = "revoked:" + p0ProxyBindingSecrets[9]
	case "explicit":
	case "normal":
	default:
		t.Fatalf("unknown Gemini fixture mode %q", mode)
	}

	loginsPath := filepath.Join(filepath.Dir(provider.Path()), "logins.json")
	data, err := os.ReadFile(loginsPath)
	if err != nil {
		t.Fatal(err)
	}
	var entries []map[string]any
	if err := json.Unmarshal(data, &entries); err != nil {
		t.Fatal(err)
	}
	entries = append(entries, additions...)
	p0ProxyBindingWrite(t, loginsPath, entries)

	if err := catalog.SaveLive("gemini", "", []catalog.Model{
		{ID: p0ProxyGeminiModel, Name: "P0 Gemini Explicit Model"},
		{ID: "p0-gemini-model-b", Name: "P0 Gemini Model B"},
	}); err != nil {
		t.Fatal(err)
	}
	catalog.Reset()
	provider.ForgetAccounts()

	p := p0ProxyBindingFind(t, "gemini")
	if p.Account == nil || p.Account.Agent != "gemini" {
		t.Fatal("synthetic Gemini subscription was not discovered")
	}
	p.Name = "P0 Gemini subscription"
	p.Off = true
	p.Proxy = "http://127.0.0.1:19410"
	p.Models, p.NoModels, p.BestInFamily, p.FreeOnly = nil, false, false, false
	if mode == "explicit" {
		p.Models = []string{p0ProxyGeminiModel}
	}
	p.AccountProxies = map[string]string{
		p0ProxyGeminiA: "http://127.0.0.1:19411",
		p0ProxyGeminiB: "http://127.0.0.1:19412",
	}
	if err := provider.Save(p); err != nil {
		t.Fatalf("seed Gemini settings: %v", err)
	}
	provider.ForgetAccounts()

	raw := p0ProxyDTOReadRaw(t, "gemini")
	return p0ProxyBindingStored(t, "gemini"), raw, p0ProxyGeminiA, p0ProxyGeminiB
}

func p0ProxyGeminiScopeAttempt(ops *p0ProxyGuardIO, reviewed []byte, target string) string {
	return p0ProxyScopeAttemptWithCandidate(ops, reviewed, target, p0ProxyGeminiCandidate)
}

func TestP0ProxyGeminiNativeAccountScope(t *testing.T) {
	t.Run("keeps old provider and sibling account proxies", func(t *testing.T) {
		before, raw, target, sibling := p0ProxyGeminiSeed(t, "normal")
		var public p0ProxyGeminiPublic
		if err := json.Unmarshal(raw, &public); err != nil {
			t.Fatal(err)
		}
		if public.ID != "gemini" || public.Account == nil || public.Account.Agent != "gemini" ||
			len(public.Account.Logins) != 2 || public.AccountProxies[target] != "http://127.0.0.1:19411" ||
			public.AccountProxies[sibling] != "http://127.0.0.1:19412" {
			t.Fatal("formal Gemini GET did not expose the expected synthetic identities and prior proxies")
		}

		ops := &p0ProxyGuardIO{t: t, id: "gemini"}
		if state := p0ProxyGeminiScopeAttempt(ops, raw, target); state != "config-observed/health-unverified" || ops.saves != 1 {
			t.Fatalf("Gemini native candidate state=%s saves=%d", state, ops.saves)
		}
		before.AccountProxies[target] = "http://127.0.0.1:19401"
		p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "gemini"))
	})

	t.Run("rejects duplicate public identity without saving", func(t *testing.T) {
		before, raw, target, _ := p0ProxyGeminiSeed(t, "duplicate")
		var public p0ProxyGeminiPublic
		if err := json.Unmarshal(raw, &public); err != nil {
			t.Fatal(err)
		}
		count := 0
		for _, login := range public.Account.Logins {
			if login.User == target {
				count++
			}
		}
		if count != 2 {
			t.Fatalf("formal GET has %d duplicate Gemini identities, want 2", count)
		}
		ops := &p0ProxyGuardIO{t: t, id: "gemini"}
		if state := p0ProxyGeminiScopeAttempt(ops, raw, target); state != "rejected" || ops.saves != 0 {
			t.Fatalf("duplicate identity state=%s saves=%d", state, ops.saves)
		}
		p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "gemini"))
	})

	t.Run("rejects a lapsed login without saving", func(t *testing.T) {
		before, raw, target, sibling := p0ProxyGeminiSeed(t, "lapsed")
		var public p0ProxyGeminiPublic
		if err := json.Unmarshal(raw, &public); err != nil {
			t.Fatal(err)
		}
		lapsed := false
		for _, login := range public.Account.Logins {
			if login.User == target && login.Lapsed != "" {
				lapsed = true
			}
		}
		if !lapsed {
			t.Fatal("formal GET did not expose the synthetic revoked Gemini login as lapsed")
		}
		ops := &p0ProxyGuardIO{t: t, id: "gemini"}
		// Even a healthy sibling is refused while the full account scope
		// contains a lapsed login.
		if state := p0ProxyGeminiScopeAttempt(ops, raw, sibling); state != "rejected" || ops.saves != 0 {
			t.Fatalf("lapsed sibling state=%s saves=%d", state, ops.saves)
		}
		p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "gemini"))
	})

	t.Run("rejects explicit model picks without saving", func(t *testing.T) {
		before, raw, target, _ := p0ProxyGeminiSeed(t, "explicit")
		var public p0ProxyGeminiPublic
		if err := json.Unmarshal(raw, &public); err != nil {
			t.Fatal(err)
		}
		if len(public.Chosen) != 1 || public.Chosen[0] != p0ProxyGeminiModel {
			t.Fatal("formal GET did not expose the explicit Gemini model pick")
		}
		ops := &p0ProxyGuardIO{t: t, id: "gemini"}
		if state := p0ProxyGeminiScopeAttempt(ops, raw, target); state != "rejected" || ops.saves != 0 {
			t.Fatalf("explicit model state=%s saves=%d", state, ops.saves)
		}
		p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "gemini"))
	})
}
