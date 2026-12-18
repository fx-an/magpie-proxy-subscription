package gui

// P0-Copilot THROWAWAY qualification only. The fixture checks the pinned
// provider's public identities and migration behavior with synthetic logins.
// No GitHub endpoint, real account, or AI request is used.

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yetone/magpie/internal/catalog"
	"github.com/yetone/magpie/internal/provider"
)

const (
	p0ProxyCopilotGitHub = "mona"
	p0ProxyCopilotGHEA   = "mona@a.ghe.com"
	p0ProxyCopilotGHEB   = "mona@b.ghe.com"
	p0ProxyCopilotOldID  = "1111111111111111"
)

func p0ProxyCopilotLogin(id, user, host, secret string) map[string]any {
	auth := map[string]string{"oauth_token": secret}
	if host != "" {
		auth["host"] = host
	}
	return map[string]any{
		"id": id, "agent": "copilot", "user": user, "plan": "Enterprise",
		"on": true, "seen": time.Now().UTC(), "auth": auth,
	}
}

func p0ProxyCopilotSeedProvider(
	t *testing.T,
	proxies map[string]string,
) {
	t.Helper()
	path := provider.Path()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal("cannot read isolated synthetic providers")
	}
	var file map[string]json.RawMessage
	if err := json.Unmarshal(data, &file); err != nil {
		t.Fatal("cannot decode isolated synthetic providers")
	}
	var providers []json.RawMessage
	if err := json.Unmarshal(file["providers"], &providers); err != nil {
		t.Fatal("cannot decode isolated synthetic provider list")
	}
	seed := provider.Provider{
		ID: "copilot", Name: "P0 synthetic Copilot", Off: true,
		Proxy: "http://127.0.0.1:19000", AccountProxies: proxies,
	}
	raw, err := json.Marshal(seed)
	if err != nil {
		t.Fatal("cannot encode isolated synthetic Copilot provider")
	}
	file["providers"], err = json.Marshal(append(providers, raw))
	if err != nil {
		t.Fatal("cannot encode isolated synthetic provider list")
	}
	p0ProxyBindingWrite(t, path, file)
}

func p0ProxyCopilotSeed(
	t *testing.T,
	logins []map[string]any,
	proxies map[string]string,
) (provider.Provider, []byte) {
	t.Helper()
	p0ProxyBindingSetup(t)
	p0ProxyDTOSeedNativeCatalogs(t)

	path := filepath.Join(filepath.Dir(provider.Path()), "logins.json")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal("cannot read isolated synthetic logins")
	}
	var rows []map[string]any
	if err := json.Unmarshal(data, &rows); err != nil {
		t.Fatal("cannot decode isolated synthetic logins")
	}
	rows = append(rows, logins...)
	p0ProxyBindingWrite(t, path, rows)
	// Put the old-name settings in providers.json before account discovery.
	// Reading the legacy GHE login then exercises the pinned source's rename
	// and setting migration path instead of inventing a post-migration state.
	p0ProxyCopilotSeedProvider(t, proxies)
	provider.ForgetAccounts()
	// The stock provider listing is where Copilot's lazy migration settles
	// its renamed login and moves the matching settings before later saves.
	provider.Logins("copilot")
	provider.ForgetAccounts()

	p := p0ProxyBindingFind(t, "copilot")
	if p.Account == nil || p.Account.Agent != "copilot" {
		t.Fatal("synthetic Copilot sign-ins were not discovered")
	}
	if err := catalog.SaveLive("copilot", p.Chat, []catalog.Model{
		{ID: "p0-copilot-model", Name: "P0 Copilot"},
	}); err != nil {
		t.Fatal("cannot seed offline Copilot catalog")
	}
	p.Name = "P0 synthetic Copilot"
	p.Off = true
	p.Models, p.NoModels, p.BestInFamily, p.FreeOnly = nil, false, false, false
	if err := provider.Save(p); err != nil {
		t.Fatal("cannot seed isolated Copilot settings")
	}
	provider.ForgetAccounts()
	before := p0ProxyBindingStored(t, "copilot")
	raw := p0ProxyDTOReadRaw(t, "copilot")
	return before, raw
}

func p0ProxyCopilotCandidate(raw []byte, target string) (map[string]any, error) {
	form, err := p0ProxyNativeScopeCandidate(raw, target, "copilot")
	if err != nil {
		return nil, err
	}
	var public providerJSON
	if json.Unmarshal(raw, &public) != nil || public.Account == nil {
		return nil, errP0ProxyCopilotIdentity
	}
	for _, login := range public.Account.Logins {
		if !p0ProxyCopilotPublicName(login.User) {
			return nil, errP0ProxyCopilotIdentity
		}
	}
	if !p0ProxyCopilotPublicName(target) {
		return nil, errP0ProxyCopilotIdentity
	}
	return form, nil
}

var errP0ProxyCopilotIdentity = errors.New("invalid Copilot identity")

func p0ProxyCopilotPublicName(user string) bool {
	if user == "" || user != strings.TrimSpace(user) {
		return false
	}
	login, host, hasHost := strings.Cut(user, "@")
	if login == "" || strings.ContainsAny(login, "@/\\ \t\r\n") {
		return false
	}
	if !hasHost {
		return true
	}
	if host == "" || host != strings.ToLower(host) || !strings.HasSuffix(host, ".ghe.com") {
		return false
	}
	label := strings.TrimSuffix(host, ".ghe.com")
	if label == "" || len(label) > 63 || strings.Contains(label, ".") ||
		label[0] == '-' || label[len(label)-1] == '-' {
		return false
	}
	for i := range label {
		c := label[i]
		if (c < 'a' || c > 'z') && (c < '0' || c > '9') && c != '-' {
			return false
		}
	}
	return true
}

func p0ProxyCopilotAttempt(ops *p0ProxyGuardIO, reviewed []byte, target string) string {
	return p0ProxyScopeAttemptWithCandidate(ops, reviewed, target, p0ProxyCopilotCandidate)
}

func p0ProxyCopilotReadLogins(t *testing.T) []map[string]json.RawMessage {
	t.Helper()
	path := filepath.Join(filepath.Dir(provider.Path()), "logins.json")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal("cannot read isolated synthetic logins")
	}
	var rows []map[string]json.RawMessage
	if err := json.Unmarshal(data, &rows); err != nil {
		t.Fatal("cannot decode isolated synthetic logins")
	}
	return rows
}

func TestP0ProxyCopilotHostSpecificIdentitiesBindIndependently(t *testing.T) {
	before, raw := p0ProxyCopilotSeed(t, []map[string]any{
		p0ProxyCopilotLogin("1000000000000001", p0ProxyCopilotGitHub, "", p0ProxyBindingSecrets[18]),
		p0ProxyCopilotLogin("1000000000000002", "mona", "a.ghe.com", p0ProxyBindingSecrets[19]),
		p0ProxyCopilotLogin("1000000000000003", "mona", "b.ghe.com", p0ProxyBindingSecrets[20]),
		p0ProxyCopilotLogin("1000000000000004", "hubot", "", p0ProxyBindingSecrets[21]),
	}, map[string]string{
		p0ProxyCopilotGitHub: "http://127.0.0.1:19411",
		p0ProxyCopilotGHEA:   "http://127.0.0.1:19412",
		p0ProxyCopilotGHEB:   "http://127.0.0.1:19413",
		"hubot":              "http://127.0.0.1:19414",
		"p0-orphan":          "http://127.0.0.1:19415",
	})

	var public struct {
		ID      string `json:"id"`
		Account *struct {
			Agent  string `json:"agent"`
			Logins []struct {
				User string `json:"user"`
			} `json:"logins"`
		} `json:"account"`
		AccountProxies map[string]string `json:"accountProxies"`
	}
	if err := json.Unmarshal(raw, &public); err != nil {
		t.Fatal("formal Copilot GET was not valid JSON")
	}
	if public.ID != "copilot" || public.Account == nil || public.Account.Agent != "copilot" ||
		len(public.Account.Logins) != 4 {
		t.Fatal("formal GET did not expose the expected synthetic Copilot account scope")
	}
	seen := map[string]bool{}
	for _, login := range public.Account.Logins {
		seen[login.User] = true
	}
	for _, user := range []string{p0ProxyCopilotGitHub, p0ProxyCopilotGHEA, p0ProxyCopilotGHEB, "hubot"} {
		if !seen[user] {
			t.Fatalf("formal GET omitted expected host-scoped identity %q", user)
		}
	}
	if p0ProxyBindingPublicReadback(t, "copilot")[p0ProxyCopilotGHEA] != "http://127.0.0.1:19412" {
		t.Fatal("formal GET did not preserve the GHE A proxy before binding")
	}

	ops := &p0ProxyGuardIO{t: t, id: "copilot"}
	if state := p0ProxyCopilotAttempt(ops, raw, p0ProxyCopilotGHEA); state != "config-observed/health-unverified" || ops.saves != 1 {
		t.Fatalf("host-scoped Copilot binding state=%s saves=%d", state, ops.saves)
	}
	before.AccountProxies[p0ProxyCopilotGHEA] = "http://127.0.0.1:19401"
	p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "copilot"))
	for user, want := range map[string]string{
		p0ProxyCopilotGitHub: "http://127.0.0.1:19411",
		p0ProxyCopilotGHEA:   "http://127.0.0.1:19401",
		p0ProxyCopilotGHEB:   "http://127.0.0.1:19413",
		"hubot":              "http://127.0.0.1:19414",
	} {
		if got := provider.ProxyOfLogin("copilot", user); got != want {
			t.Errorf("Copilot proxy for %q = %q, want %q", user, got, want)
		}
	}
}

func TestP0ProxyCopilotLegacyEnterpriseNameMovesItsProxy(t *testing.T) {
	before, raw := p0ProxyCopilotSeed(t, []map[string]any{
		p0ProxyCopilotLogin(p0ProxyCopilotOldID, "mona", "a.ghe.com", p0ProxyBindingSecrets[19]),
		p0ProxyCopilotLogin("2000000000000002", "hubot", "", p0ProxyBindingSecrets[21]),
	}, map[string]string{
		"mona":   "http://127.0.0.1:19421",
		"hubot":  "http://127.0.0.1:19422",
		"orphan": "http://127.0.0.1:19423",
	})

	var public struct {
		Account *struct {
			Logins []struct {
				User string `json:"user"`
			} `json:"logins"`
		} `json:"account"`
		AccountProxies map[string]string `json:"accountProxies"`
	}
	if err := json.Unmarshal(raw, &public); err != nil || public.Account == nil {
		t.Fatal("formal Copilot GET did not expose its account object")
	}
	seen := map[string]bool{}
	for _, login := range public.Account.Logins {
		seen[login.User] = true
	}
	if !seen[p0ProxyCopilotGHEA] || seen["mona"] ||
		public.AccountProxies[p0ProxyCopilotGHEA] != "http://127.0.0.1:19421" ||
		public.AccountProxies["hubot"] != "http://127.0.0.1:19422" ||
		public.AccountProxies["orphan"] != "http://127.0.0.1:19423" {
		t.Fatalf("legacy GHE identity or proxy migration was not reflected in formal GET: users=%v proxies=%v", seen, public.AccountProxies)
	}
	rows := p0ProxyCopilotReadLogins(t)
	var migratedID string
	for _, row := range rows {
		var agent, user, id string
		_ = json.Unmarshal(row["agent"], &agent)
		_ = json.Unmarshal(row["user"], &user)
		_ = json.Unmarshal(row["id"], &id)
		if agent == "copilot" && user == p0ProxyCopilotGHEA {
			migratedID = id
		}
	}
	if migratedID != p0ProxyCopilotOldID {
		t.Fatal("host-qualified rename did not preserve the saved login's stable ID")
	}

	ops := &p0ProxyGuardIO{t: t, id: "copilot"}
	if state := p0ProxyCopilotAttempt(ops, raw, p0ProxyCopilotGHEA); state != "config-observed/health-unverified" || ops.saves != 1 {
		t.Fatalf("legacy Copilot binding state=%s saves=%d", state, ops.saves)
	}
	before.AccountProxies = map[string]string{
		p0ProxyCopilotGHEA: "http://127.0.0.1:19401",
		"hubot":            "http://127.0.0.1:19422",
		"orphan":           "http://127.0.0.1:19423",
	}
	p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "copilot"))
}

func TestP0ProxyCopilotLegacyRenameKeepsAmbiguousGitHubMapping(t *testing.T) {
	before, raw := p0ProxyCopilotSeed(t, []map[string]any{
		p0ProxyCopilotLogin("3000000000000001", "mona", "", p0ProxyBindingSecrets[18]),
		p0ProxyCopilotLogin(p0ProxyCopilotOldID, "mona", "a.ghe.com", p0ProxyBindingSecrets[19]),
		p0ProxyCopilotLogin("3000000000000003", "hubot", "", p0ProxyBindingSecrets[21]),
	}, map[string]string{
		"mona":  "http://127.0.0.1:19431",
		"hubot": "http://127.0.0.1:19432",
	})

	var public struct {
		Account *struct {
			Logins []struct {
				User string `json:"user"`
			} `json:"logins"`
		} `json:"account"`
		AccountProxies map[string]string `json:"accountProxies"`
	}
	if err := json.Unmarshal(raw, &public); err != nil || public.Account == nil {
		t.Fatal("formal Copilot GET did not expose the colliding account scope")
	}
	seen := map[string]int{}
	for _, login := range public.Account.Logins {
		seen[login.User]++
	}
	if seen[p0ProxyCopilotGitHub] != 1 || seen[p0ProxyCopilotGHEA] != 1 ||
		public.AccountProxies["mona"] != "http://127.0.0.1:19431" ||
		public.AccountProxies[p0ProxyCopilotGHEA] != "" ||
		public.AccountProxies["hubot"] != "http://127.0.0.1:19432" {
		t.Fatal("ambiguous legacy name was reassigned from GitHub to the GHE identity")
	}

	ops := &p0ProxyGuardIO{t: t, id: "copilot"}
	if state := p0ProxyCopilotAttempt(ops, raw, p0ProxyCopilotGHEA); state != "config-observed/health-unverified" || ops.saves != 1 {
		t.Fatalf("new GHE binding beside same-named GitHub login state=%s saves=%d", state, ops.saves)
	}
	before.AccountProxies = map[string]string{
		"mona":             "http://127.0.0.1:19431",
		p0ProxyCopilotGHEA: "http://127.0.0.1:19401",
		"hubot":            "http://127.0.0.1:19432",
	}
	p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "copilot"))
}

func TestP0ProxyCopilotStaleHostPreviewDoesNotSave(t *testing.T) {
	before, reviewed := p0ProxyCopilotSeed(t, []map[string]any{
		p0ProxyCopilotLogin("4000000000000001", "mona", "", p0ProxyBindingSecrets[18]),
		p0ProxyCopilotLogin("4000000000000002", "mona", "a.ghe.com", p0ProxyBindingSecrets[19]),
		p0ProxyCopilotLogin("4000000000000003", "mona", "b.ghe.com", p0ProxyBindingSecrets[20]),
		p0ProxyCopilotLogin("4000000000000004", "hubot", "", p0ProxyBindingSecrets[21]),
	}, map[string]string{
		"mona":             "http://127.0.0.1:19441",
		p0ProxyCopilotGHEA: "http://127.0.0.1:19442",
		p0ProxyCopilotGHEB: "http://127.0.0.1:19443",
		"hubot":            "http://127.0.0.1:19444",
	})

	rows := p0ProxyCopilotReadLogins(t)
	kept := make([]map[string]json.RawMessage, 0, len(rows))
	for _, row := range rows {
		var agent, user string
		_ = json.Unmarshal(row["agent"], &agent)
		_ = json.Unmarshal(row["user"], &user)
		if agent != "copilot" || user != p0ProxyCopilotGHEA {
			kept = append(kept, row)
		}
	}
	path := filepath.Join(filepath.Dir(provider.Path()), "logins.json")
	p0ProxyBindingWrite(t, path, kept)
	provider.ForgetAccounts()
	current := p0ProxyDTOReadRaw(t, "copilot")
	var public struct {
		Account *struct {
			Logins []struct {
				User string `json:"user"`
			} `json:"logins"`
		} `json:"account"`
	}
	if err := json.Unmarshal(current, &public); err != nil || public.Account == nil {
		t.Fatal("current Copilot GET did not expose account scope")
	}
	for _, login := range public.Account.Logins {
		if login.User == p0ProxyCopilotGHEA {
			t.Fatal("synthetic GHE account removal was not visible to a fresh GET")
		}
	}

	ops := &p0ProxyGuardIO{t: t, id: "copilot"}
	if state := p0ProxyCopilotAttempt(ops, reviewed, p0ProxyCopilotGHEA); state != "conflict" || ops.saves != 0 {
		t.Fatalf("stale Copilot host preview state=%s saves=%d", state, ops.saves)
	}
	p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "copilot"))
}

func TestP0ProxyCopilotRejectsMalformedHostIdentity(t *testing.T) {
	before, raw := p0ProxyCopilotSeed(t, []map[string]any{
		p0ProxyCopilotLogin("5000000000000001", p0ProxyCopilotGitHub, "", p0ProxyBindingSecrets[18]),
		p0ProxyCopilotLogin("5000000000000002", "mona", "a.ghe.com", p0ProxyBindingSecrets[19]),
	}, map[string]string{
		p0ProxyCopilotGitHub: "http://127.0.0.1:19451",
		p0ProxyCopilotGHEA:   "http://127.0.0.1:19452",
	})
	for _, malformed := range []string{"@a.ghe.com", "mona@a.b.ghe.com", "mona@a.ghe.com.evil.invalid", "mona@@a.ghe.com"} {
		if _, err := p0ProxyCopilotCandidate(raw, malformed); err == nil {
			t.Errorf("malformed host-qualified target %q was accepted", malformed)
		}
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal("cannot read formal Copilot DTO")
	}
	var account map[string]json.RawMessage
	if err := json.Unmarshal(fields["account"], &account); err != nil {
		t.Fatal("cannot inspect formal Copilot account DTO")
	}
	var entries []map[string]json.RawMessage
	if err := json.Unmarshal(account["logins"], &entries); err != nil {
		t.Fatal("cannot inspect formal Copilot login DTO")
	}
	for _, malformed := range []string{"@a.ghe.com", "mona@a.b.ghe.com", "mona@a.ghe.com.evil.invalid"} {
		entries[1]["user"] = p0ProxyBindingJSON(t, malformed)
		account["logins"] = p0ProxyBindingJSON(t, entries)
		fields["account"] = p0ProxyBindingJSON(t, account)
		if _, err := p0ProxyCopilotCandidate(p0ProxyBindingJSON(t, fields), p0ProxyCopilotGitHub); err == nil {
			t.Errorf("malformed public login identity %q was accepted", malformed)
		}
	}
	entries[1]["user"] = p0ProxyBindingJSON(t, "Mona@a.ghe.com")
	account["logins"] = p0ProxyBindingJSON(t, entries)
	fields["account"] = p0ProxyBindingJSON(t, account)
	if _, err := p0ProxyCopilotCandidate(p0ProxyBindingJSON(t, fields), "Mona@a.ghe.com"); err != nil {
		t.Fatalf("valid mixed-case GitHub login was rejected: %v", err)
	}

	entries[1]["user"] = p0ProxyBindingJSON(t, "mona@a.b.ghe.com")
	account["logins"] = p0ProxyBindingJSON(t, entries)
	fields["account"] = p0ProxyBindingJSON(t, account)
	ops := &p0ProxyGuardIO{t: t, id: "copilot"}
	if state := p0ProxyCopilotAttempt(ops, p0ProxyBindingJSON(t, fields), p0ProxyCopilotGitHub); state != "rejected" || ops.saves != 0 {
		t.Fatalf("malformed public host identity state=%s saves=%d", state, ops.saves)
	}
	p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "copilot"))
}
