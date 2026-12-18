package gui

// P0-ChatGPT API THROWAWAY qualification only. The fixtures use synthetic
// Sign in with ChatGPT records and the real provider admin handlers.
// No OpenAI endpoint, real account, or model request is used.

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/yetone/magpie/internal/provider"
)

const (
	p0ProxyChatGPTAPIPrimary   = "me@example.invalid"
	p0ProxyChatGPTAPIWorkspace = "me@example.invalid · 2"
	p0ProxyChatGPTSibling      = "sibling@example.invalid"
)

func p0ProxyChatGPTAPILogin(
	id, user, clientID, access, refresh string,
) map[string]any {
	return map[string]any{
		"id": id, "agent": "chatgpt-api", "user": user, "plan": "plus",
		"on": true, "seen": time.Now().UTC(),
		"auth": map[string]any{
			"clientId": clientID, "hostId": "urn:uuid:p0-chatgpt-host",
			"sub": "p0-chatgpt-shared-subject", "email": "me@example.invalid",
			"access": access, "refresh": refresh,
			"expires": time.Now().Add(24 * time.Hour).UTC(),
		},
	}
}

func p0ProxyChatGPTAPISeedProvider(t *testing.T, proxies map[string]string) {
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
		ID: "chatgpt-api", Name: "P0 synthetic ChatGPT API", Off: true,
		Proxy: "http://127.0.0.1:19010", AccountProxies: proxies,
	}
	raw, err := json.Marshal(seed)
	if err != nil {
		t.Fatal("cannot encode isolated synthetic ChatGPT API provider")
	}
	file["providers"], err = json.Marshal(append(providers, raw))
	if err != nil {
		t.Fatal("cannot encode isolated synthetic provider list")
	}
	p0ProxyBindingWrite(t, path, file)
}

func p0ProxyChatGPTAPISeed(
	t *testing.T,
	logins []map[string]any,
	proxies map[string]string,
) (provider.Provider, json.RawMessage, []byte) {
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
	loginSnapshot, err := os.ReadFile(path)
	if err != nil {
		t.Fatal("cannot snapshot isolated synthetic logins")
	}

	p0ProxyChatGPTAPISeedProvider(t, proxies)
	provider.ForgetAccounts()
	listed := provider.Logins("chatgpt-api")
	if len(listed) != len(logins) {
		t.Fatalf("synthetic ChatGPT API login count %d, want %d", len(listed), len(logins))
	}
	provider.ForgetAccounts()
	p := p0ProxyBindingFind(t, "chatgpt-api")
	if p.Account == nil || p.Account.Agent != "chatgpt-api" {
		t.Fatal("synthetic ChatGPT API account was not discovered")
	}
	p.Name = "P0 synthetic ChatGPT API"
	p.Off = true
	p.Models, p.NoModels, p.BestInFamily, p.FreeOnly = nil, false, false, false
	if err := provider.Save(p); err != nil {
		t.Fatal("cannot seed isolated ChatGPT API settings")
	}
	provider.ForgetAccounts()

	before := p0ProxyBindingStored(t, "chatgpt-api")
	raw := p0ProxyDTOReadRaw(t, "chatgpt-api")
	return before, raw, loginSnapshot
}

func p0ProxyChatGPTAPICandidate(raw []byte, target string) (map[string]any, error) {
	return p0ProxyNativeScopeCandidate(raw, target, "chatgpt-api")
}

func p0ProxyChatGPTAPIAttempt(ops *p0ProxyGuardIO, reviewed []byte, target string) string {
	return p0ProxyScopeAttemptWithCandidate(ops, reviewed, target, p0ProxyChatGPTAPICandidate)
}

func p0ProxyChatGPTAPIReadLogins(t *testing.T) []map[string]json.RawMessage {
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

func TestP0ProxyChatGPTAPIWorkspaceRegistrationsBindIndependently(t *testing.T) {
	before, raw, loginSnapshot := p0ProxyChatGPTAPISeed(t, []map[string]any{
		p0ProxyChatGPTAPILogin(
			"6100000000000001", p0ProxyChatGPTAPIPrimary, "p0-client-workspace-1",
			"p0-canary-chatgpt-ws1-access-0123456789abcdef",
			"p0-canary-chatgpt-ws1-refresh-0123456789abcdef",
		),
		p0ProxyChatGPTAPILogin(
			"6100000000000002", p0ProxyChatGPTAPIWorkspace, "p0-client-workspace-2",
			"p0-canary-chatgpt-ws2-access-0123456789abcdef",
			"p0-canary-chatgpt-ws2-refresh-0123456789abcdef",
		),
		p0ProxyChatGPTAPILogin(
			"6100000000000003", p0ProxyChatGPTSibling, "p0-client-sibling",
			"p0-canary-chatgpt-sibling-access-0123456789abcdef",
			"p0-canary-chatgpt-sibling-refresh-0123456789abcdef",
		),
	}, map[string]string{
		p0ProxyChatGPTAPIPrimary:   "http://127.0.0.1:19511",
		p0ProxyChatGPTAPIWorkspace: "http://127.0.0.1:19512",
		p0ProxyChatGPTSibling:      "http://127.0.0.1:19513",
		"p0-chatgpt-orphan":        "http://127.0.0.1:19514",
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
		t.Fatal("formal ChatGPT API GET was not valid JSON")
	}
	if public.ID != "chatgpt-api" || public.Account == nil ||
		public.Account.Agent != "chatgpt-api" || len(public.Account.Logins) != 3 {
		t.Fatal("formal GET did not expose the expected synthetic ChatGPT API scope")
	}
	seen := map[string]bool{}
	for _, login := range public.Account.Logins {
		seen[login.User] = true
	}
	for _, user := range []string{
		p0ProxyChatGPTAPIPrimary, p0ProxyChatGPTAPIWorkspace, p0ProxyChatGPTSibling,
	} {
		if !seen[user] {
			t.Fatalf("formal GET omitted expected synthetic identity %q", user)
		}
	}
	registrationByUser := map[string]string{}
	for _, row := range p0ProxyChatGPTAPIReadLogins(t) {
		var agent, user string
		if json.Unmarshal(row["agent"], &agent) != nil {
			t.Fatal("cannot decode stored synthetic login provider")
		}
		if agent != "chatgpt-api" {
			continue
		}
		if json.Unmarshal(row["user"], &user) != nil {
			t.Fatal("cannot decode stored synthetic ChatGPT API identity")
		}
		if _, exists := registrationByUser[user]; exists {
			t.Fatal("stored synthetic ChatGPT API identity was not unique")
		}
		var auth struct {
			ClientID string `json:"clientId"`
		}
		if json.Unmarshal(row["auth"], &auth) != nil {
			t.Fatal("cannot decode stored synthetic ChatGPT API registration")
		}
		registrationByUser[user] = auth.ClientID
	}
	if registrationByUser[p0ProxyChatGPTAPIPrimary] != "p0-client-workspace-1" ||
		registrationByUser[p0ProxyChatGPTAPIWorkspace] != "p0-client-workspace-2" ||
		registrationByUser[p0ProxyChatGPTSibling] != "p0-client-sibling" ||
		len(registrationByUser) != 3 {
		t.Fatal("public ChatGPT API identities did not map to their distinct synthetic registrations")
	}
	if bytes.Contains(raw, []byte("p0-client-workspace-1")) ||
		bytes.Contains(raw, []byte("p0-client-workspace-2")) ||
		bytes.Contains(raw, []byte("p0-client-sibling")) {
		t.Fatal("formal GET exposed synthetic registration client IDs")
	}
	if public.AccountProxies[p0ProxyChatGPTAPIWorkspace] != "http://127.0.0.1:19512" ||
		public.AccountProxies["p0-chatgpt-orphan"] != "http://127.0.0.1:19514" {
		t.Fatal("formal GET did not retain the workspace or canonical orphan proxy")
	}

	ops := &p0ProxyGuardIO{t: t, id: "chatgpt-api"}
	if state := p0ProxyChatGPTAPIAttempt(ops, raw, p0ProxyChatGPTAPIWorkspace); state != "config-observed/health-unverified" || ops.saves != 1 {
		t.Fatalf("workspace binding state=%s saves=%d", state, ops.saves)
	}
	before.AccountProxies[p0ProxyChatGPTAPIWorkspace] = "http://127.0.0.1:19401"
	p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "chatgpt-api"))
	for user, want := range map[string]string{
		p0ProxyChatGPTAPIPrimary:   "http://127.0.0.1:19511",
		p0ProxyChatGPTAPIWorkspace: "http://127.0.0.1:19401",
		p0ProxyChatGPTSibling:      "http://127.0.0.1:19513",
	} {
		if got := provider.ProxyOfLogin("chatgpt-api", user); got != want {
			t.Errorf("ChatGPT API proxy for %q = %q, want %q", user, got, want)
		}
	}
	afterLogins := p0ProxyChatGPTAPIReadLogins(t)
	if !reflect.DeepEqual(loginSnapshot, p0ProxyBindingJSON(t, afterLogins)) {
		t.Fatal("proxy binding changed the synthetic login credentials or registration identities")
	}
}

func TestP0ProxyChatGPTAPIStaleWorkspacePreviewDoesNotSave(t *testing.T) {
	before, reviewed, _ := p0ProxyChatGPTAPISeed(t, []map[string]any{
		p0ProxyChatGPTAPILogin(
			"6200000000000001", p0ProxyChatGPTAPIPrimary, "p0-client-workspace-1",
			"p0-canary-chatgpt-ws1-access-0123456789abcdef",
			"p0-canary-chatgpt-ws1-refresh-0123456789abcdef",
		),
		p0ProxyChatGPTAPILogin(
			"6200000000000002", p0ProxyChatGPTAPIWorkspace, "p0-client-workspace-2",
			"p0-canary-chatgpt-ws2-access-0123456789abcdef",
			"p0-canary-chatgpt-ws2-refresh-0123456789abcdef",
		),
		p0ProxyChatGPTAPILogin(
			"6200000000000003", p0ProxyChatGPTSibling, "p0-client-sibling",
			"p0-canary-chatgpt-sibling-access-0123456789abcdef",
			"p0-canary-chatgpt-sibling-refresh-0123456789abcdef",
		),
	}, map[string]string{
		p0ProxyChatGPTAPIPrimary:   "http://127.0.0.1:19521",
		p0ProxyChatGPTAPIWorkspace: "http://127.0.0.1:19522",
		p0ProxyChatGPTSibling:      "http://127.0.0.1:19523",
	})

	rows := p0ProxyChatGPTAPIReadLogins(t)
	kept := make([]map[string]json.RawMessage, 0, len(rows))
	for _, row := range rows {
		var agent, user string
		_ = json.Unmarshal(row["agent"], &agent)
		_ = json.Unmarshal(row["user"], &user)
		if agent != "chatgpt-api" || user != p0ProxyChatGPTAPIWorkspace {
			kept = append(kept, row)
		}
	}
	path := filepath.Join(filepath.Dir(provider.Path()), "logins.json")
	p0ProxyBindingWrite(t, path, kept)
	provider.ForgetAccounts()
	current := p0ProxyDTOReadRaw(t, "chatgpt-api")
	var public struct {
		Account *struct {
			Logins []struct {
				User string `json:"user"`
			} `json:"logins"`
		} `json:"account"`
	}
	if err := json.Unmarshal(current, &public); err != nil || public.Account == nil {
		t.Fatal("current ChatGPT API GET did not expose its account scope")
	}
	for _, login := range public.Account.Logins {
		if login.User == p0ProxyChatGPTAPIWorkspace {
			t.Fatal("synthetic ChatGPT API workspace removal was not visible to a fresh GET")
		}
	}

	ops := &p0ProxyGuardIO{t: t, id: "chatgpt-api"}
	if state := p0ProxyChatGPTAPIAttempt(ops, reviewed, p0ProxyChatGPTAPIWorkspace); state != "conflict" || ops.saves != 0 {
		t.Fatalf("stale ChatGPT API workspace preview state=%s saves=%d", state, ops.saves)
	}
	p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "chatgpt-api"))
}

func TestP0ProxyChatGPTAPIRejectsDuplicateLapsedAndPickedScopes(t *testing.T) {
	before, raw, _ := p0ProxyChatGPTAPISeed(t, []map[string]any{
		p0ProxyChatGPTAPILogin(
			"6300000000000001", p0ProxyChatGPTAPIPrimary, "p0-client-workspace-1",
			"p0-canary-chatgpt-ws1-access-0123456789abcdef",
			"p0-canary-chatgpt-ws1-refresh-0123456789abcdef",
		),
		p0ProxyChatGPTAPILogin(
			"6300000000000002", p0ProxyChatGPTAPIWorkspace, "p0-client-workspace-2",
			"p0-canary-chatgpt-ws2-access-0123456789abcdef",
			"p0-canary-chatgpt-ws2-refresh-0123456789abcdef",
		),
	}, map[string]string{
		p0ProxyChatGPTAPIPrimary:   "http://127.0.0.1:19531",
		p0ProxyChatGPTAPIWorkspace: "http://127.0.0.1:19532",
	})

	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal("cannot inspect formal ChatGPT API DTO")
	}
	var account map[string]json.RawMessage
	if err := json.Unmarshal(fields["account"], &account); err != nil {
		t.Fatal("cannot inspect formal ChatGPT API account DTO")
	}
	var entries []map[string]json.RawMessage
	if err := json.Unmarshal(account["logins"], &entries); err != nil || len(entries) != 2 {
		t.Fatal("cannot inspect formal ChatGPT API login DTO")
	}

	cases := map[string]func(map[string]json.RawMessage){
		"duplicate identity": func(fields map[string]json.RawMessage) {
			var account map[string]json.RawMessage
			_ = json.Unmarshal(fields["account"], &account)
			var entries []map[string]json.RawMessage
			_ = json.Unmarshal(account["logins"], &entries)
			entries[1]["user"] = p0ProxyBindingJSON(t, p0ProxyChatGPTAPIPrimary)
			account["logins"] = p0ProxyBindingJSON(t, entries)
			fields["account"] = p0ProxyBindingJSON(t, account)
		},
		"lapsed login": func(fields map[string]json.RawMessage) {
			var account map[string]json.RawMessage
			_ = json.Unmarshal(fields["account"], &account)
			var entries []map[string]json.RawMessage
			_ = json.Unmarshal(account["logins"], &entries)
			entries[1]["lapsed"] = p0ProxyBindingJSON(t, "synthetic login lapsed")
			account["logins"] = p0ProxyBindingJSON(t, entries)
			fields["account"] = p0ProxyBindingJSON(t, account)
		},
		"explicit model pick": func(fields map[string]json.RawMessage) {
			fields["chosen"] = p0ProxyBindingJSON(t, []string{"p0-chatgpt-model"})
		},
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			input := make(map[string]json.RawMessage, len(fields))
			for key, value := range fields {
				input[key] = append(json.RawMessage(nil), value...)
			}
			mutate(input)
			ops := &p0ProxyGuardIO{t: t, id: "chatgpt-api"}
			if state := p0ProxyChatGPTAPIAttempt(ops, p0ProxyBindingJSON(t, input), p0ProxyChatGPTAPIPrimary); state != "rejected" || ops.saves != 0 {
				t.Fatalf("invalid ChatGPT API scope state=%s saves=%d", state, ops.saves)
			}
		})
	}
	p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "chatgpt-api"))
}
