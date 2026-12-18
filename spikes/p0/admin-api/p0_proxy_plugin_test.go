package gui

// P0-Plugin THROWAWAY qualification only. Account identities come solely
// from the formal public login list. Plugin metadata and credentials are
// synthetic, and the fixed upstream test environment blocks public networking.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yetone/magpie/internal/plugin"
	"github.com/yetone/magpie/internal/provider"
)

const p0ProxyPluginID = "p0-mixed"

func p0ProxyPluginCandidate(raw []byte, target string) (map[string]any, error) {
	var public providerJSON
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
	if public.ID == "" || public.Preset != "" || public.Move != nil ||
		public.Account == nil || public.Account.Builtin == "" ||
		public.Account.Agent != public.ID || provider.PluginID(public.Account.Builtin) != public.ID ||
		len(public.Account.Logins) == 0 || len(public.KeyList) != 0 {
		return nil, fmt.Errorf("not a listed plugin account provider")
	}
	if len(public.Chosen) != 0 {
		return nil, fmt.Errorf("explicit model selection")
	}
	for _, key := range []string{"noModels", "bestInFamily", "freeOnly"} {
		if string(bytes.TrimSpace(fields[key])) != "false" {
			return nil, fmt.Errorf("model policy is not the narrow explicit default")
		}
	}

	known := make(map[string]bool, len(public.Account.Logins))
	for _, login := range public.Account.Logins {
		if login.Agent != "plugin:"+public.Account.Builtin || login.Lapsed != "" ||
			login.Token || login.AccessOnly || login.Paused {
			return nil, fmt.Errorf("unsupported or unavailable plugin login")
		}
		user := strings.ToLower(strings.TrimSpace(login.User))
		if user == "" || user == "signed in" || strings.HasPrefix(user, "api key …") ||
			p0ProxyPluginGeneratedSlot(user) || known[user] {
			return nil, fmt.Errorf("ambiguous or fallback public login identity")
		}
		known[user] = true
	}
	key := strings.ToLower(strings.TrimSpace(target))
	if !known[key] {
		return nil, fmt.Errorf("target absent from current public plugin logins")
	}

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
			if !known[user] || json.Unmarshal(rawValue, &value) != nil ||
				value == "" || value != string(bytes.TrimSpace([]byte(value))) {
				return nil, fmt.Errorf("proxy map has a stale identity or noncanonical value")
			}
		}
	}

	var dto p0ProxyDTO
	if json.Unmarshal(raw, &dto) != nil {
		return nil, fmt.Errorf("invalid mapped DTO")
	}
	form := p0ProxyDTOForm(dto, key, "http://127.0.0.1:19551")
	form["pinUpstream"], form["unredacted"] = public.PinUpstream, public.Unredacted
	form["countFree"], form["billing"] = public.CountFree, public.Billing
	return form, nil
}

func p0ProxyPluginGeneratedSlot(user string) bool {
	i := strings.LastIndex(user, " (")
	if i <= 0 || !strings.HasSuffix(user, ")") {
		return false
	}
	slot := user[i+2 : len(user)-1]
	if slot == "" {
		return false
	}
	for _, r := range slot {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

func p0ProxyPluginSeed(t *testing.T, mode string) (provider.Provider, []byte, []string) {
	t.Helper()
	p0ProxyBindingSetup(t)
	t.Setenv("MAGPIE_BUN", filepath.Join(t.TempDir(), "no-plugin-host"))
	authPath := plugin.AuthPath()
	var oauthID, apiID string
	switch mode {
	case "normal":
		oauthID, apiID = "p0-oauth@example.invalid", "p0-api@example.invalid"
	case "duplicate":
		oauthID, apiID = "p0-same@example.invalid", "p0-same@example.invalid"
	case "missing":
	case "metadata":
		apiID = "p0-api@example.invalid"
	default:
		t.Fatalf("unknown plugin fixture mode %q", mode)
	}
	auth := map[string]any{
		p0ProxyPluginID: map[string]any{
			"type": "oauth", "accountId": oauthID, "refresh": p0ProxyBindingSecrets[9],
		},
		p0ProxyPluginID + "#1": map[string]any{
			"type": "api", "accountId": apiID, "key": p0ProxyBindingSecrets[14],
		},
	}
	if mode == "metadata" {
		auth[p0ProxyPluginID].(map[string]any)["metadata"] = map[string]string{
			"email": "p0-oauth-metadata@example.invalid",
		}
	}
	p0ProxyBindingWrite(t, authPath, auth)
	p0ProxyBindingWrite(t, filepath.Join(filepath.Dir(provider.Path()), "plugins.json"),
		map[string]any{"plugins": []map[string]string{{"spec": p0ProxyPluginID}}})
	plugin.UseCached([]plugin.Provider{{
		ID: p0ProxyPluginID, Spec: p0ProxyPluginID, Name: "P0 mixed plugin",
		Methods: []plugin.Method{{Type: "oauth"}, {Type: "api"}},
		Models: []plugin.Model{{
			ID: "p0-plugin-model", Name: "P0 plugin model", Tag: "listed",
		}},
	}})
	t.Cleanup(func() { plugin.UseCached(nil) })
	provider.ForgetAccounts()
	p0ProxyDTOSeedList(t, p0ProxyPluginID, "p0-plugin-model")

	raw := p0ProxyDTOReadRaw(t, p0ProxyPluginID)
	var public providerJSON
	if json.Unmarshal(raw, &public) != nil || public.Account == nil ||
		public.Account.Agent != p0ProxyPluginID || public.Account.Builtin != p0ProxyPluginID {
		t.Fatal("formal GET did not expose the synthetic plugin provider")
	}
	ids := make([]string, 0, len(public.Account.Logins))
	for _, login := range public.Account.Logins {
		ids = append(ids, strings.ToLower(strings.TrimSpace(login.User)))
	}
	if len(ids) != 2 {
		t.Fatalf("formal GET exposed %d plugin identities, want 2", len(ids))
	}
	p := provider.Provider{
		ID: p0ProxyPluginID, Name: "P0 mixed plugin", Routing: provider.Rotate,
		Unlisted: true, Fallback: []string{"p0-plugin-model"}, Proxy: "http://127.0.0.1:19500",
		Off: true, MaxRPM: 37,
		AccountProxies: map[string]string{
			ids[0]: "http://127.0.0.1:19511",
			ids[1]: "http://127.0.0.1:19512",
		},
	}
	if err := provider.Save(p); err != nil {
		t.Fatalf("seed synthetic plugin provider: %v", err)
	}
	provider.ForgetAccounts()
	raw = p0ProxyDTOReadRaw(t, p0ProxyPluginID)
	return p0ProxyBindingStored(t, p0ProxyPluginID), raw, ids
}

func p0ProxyPluginCandidateWithProxy(proxy string) p0ProxyScopeCandidateFunc {
	return func(raw []byte, target string) (map[string]any, error) {
		form, err := p0ProxyPluginCandidate(raw, target)
		if err != nil {
			return nil, err
		}
		proxies, ok := form["accountProxies"].(map[string]string)
		if !ok {
			return nil, fmt.Errorf("mapped proxy table is not a string map")
		}
		proxies[strings.ToLower(strings.TrimSpace(target))] = proxy
		return form, nil
	}
}

func p0ProxyPluginAttempt(ops *p0ProxyGuardIO, reviewed []byte, target, proxy string) string {
	return p0ProxyScopeAttemptWithCandidate(ops, reviewed, target, p0ProxyPluginCandidateWithProxy(proxy))
}

func TestP0ProxyPluginPublicLoginScope(t *testing.T) {
	t.Run("OAuth and API public identities bind independently", func(t *testing.T) {
		before, raw, ids := p0ProxyPluginSeed(t, "normal")
		var public providerJSON
		if err := json.Unmarshal(raw, &public); err != nil {
			t.Fatal(err)
		}
		if len(public.Account.Logins) != 2 || len(ids) != 2 ||
			public.Account.Logins[0].Agent != "plugin:"+p0ProxyPluginID ||
			public.Account.Logins[1].Agent != "plugin:"+p0ProxyPluginID {
			t.Fatal("formal GET did not expose two identities owned by the same plugin")
		}
		ops := &p0ProxyGuardIO{t: t, id: p0ProxyPluginID}
		for i, target := range ids {
			if i > 0 {
				raw = p0ProxyDTOReadRaw(t, p0ProxyPluginID)
			}
			proxy := fmt.Sprintf("http://127.0.0.1:1955%d", i+1)
			if state := p0ProxyPluginAttempt(ops, raw, target, proxy); state != "config-observed/health-unverified" || ops.saves != i+1 {
				t.Fatalf("plugin identity %d state=%s saves=%d", i, state, ops.saves)
			}
			before.AccountProxies[target] = proxy
		}
		after := p0ProxyBindingStored(t, p0ProxyPluginID)
		p0ProxyBindingEqual(t, before, after)
		for _, home := range []string{p0ProxyPluginID, p0ProxyPluginID + "#1"} {
			user := strings.ToLower(strings.TrimSpace(provider.PluginAccountUser(p0ProxyPluginID, home)))
			if user == "" || plugin.ProxyFor(p0ProxyPluginID, home) != before.AccountProxies[user] {
				t.Fatalf("plugin account handle %q resolved to the wrong proxy", home)
			}
		}
	})

	t.Run("duplicate underlying account IDs receive unstable slot labels and are refused", func(t *testing.T) {
		before, raw, ids := p0ProxyPluginSeed(t, "duplicate")
		base, slot := "", ""
		for _, id := range ids {
			if p0ProxyPluginGeneratedSlot(id) {
				slot = id
			} else {
				base = id
			}
		}
		if base == "" || slot == "" {
			t.Fatalf("fixed source did not expose the expected slot-derived identity pair: %q", ids)
		}
		ops := &p0ProxyGuardIO{t: t, id: p0ProxyPluginID}
		if state := p0ProxyPluginAttempt(ops, raw, base, "http://127.0.0.1:19551"); state != "rejected" || ops.saves != 0 {
			t.Fatalf("duplicate account-ID state=%s saves=%d", state, ops.saves)
		}
		p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, p0ProxyPluginID))
	})

	t.Run("missing account IDs expose fallback labels and are refused", func(t *testing.T) {
		before, raw, ids := p0ProxyPluginSeed(t, "missing")
		hasSignedIn, hasAPIHint := false, false
		for _, id := range ids {
			hasSignedIn = hasSignedIn || id == "signed in"
			hasAPIHint = hasAPIHint || strings.HasPrefix(id, "api key …")
		}
		if len(ids) != 2 || !hasSignedIn || !hasAPIHint {
			t.Fatalf("fixed source did not expose the expected fallback labels: %q", ids)
		}
		ops := &p0ProxyGuardIO{t: t, id: p0ProxyPluginID}
		if state := p0ProxyPluginAttempt(ops, raw, ids[0], "http://127.0.0.1:19551"); state != "rejected" || ops.saves != 0 {
			t.Fatalf("missing account-ID state=%s saves=%d", state, ops.saves)
		}
		p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, p0ProxyPluginID))
	})

	t.Run("unique metadata email remains a public account identity", func(t *testing.T) {
		before, raw, ids := p0ProxyPluginSeed(t, "metadata")
		target := ""
		for _, id := range ids {
			if id == "p0-oauth-metadata@example.invalid" {
				target = id
			}
		}
		if target == "" {
			t.Fatalf("metadata email was not exposed as a public user: %q", ids)
		}
		ops := &p0ProxyGuardIO{t: t, id: p0ProxyPluginID}
		if state := p0ProxyPluginAttempt(ops, raw, target, "http://127.0.0.1:19551"); state != "config-observed/health-unverified" || ops.saves != 1 {
			t.Fatalf("metadata email identity state=%s saves=%d", state, ops.saves)
		}
		before.AccountProxies[target] = "http://127.0.0.1:19551"
		p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, p0ProxyPluginID))
	})

	t.Run("public DTO hides identity provenance and changed metadata blocks rebinding", func(t *testing.T) {
		before, accountIDRaw, ids := p0ProxyPluginSeed(t, "normal")
		target := ""
		for _, id := range ids {
			if id == "p0-oauth@example.invalid" {
				target = id
			}
		}
		if target == "" {
			t.Fatalf("missing synthetic accountId identity: %q", ids)
		}

		var auth map[string]map[string]any
		data, err := os.ReadFile(plugin.AuthPath())
		if err != nil || json.Unmarshal(data, &auth) != nil {
			t.Fatal("cannot read synthetic plugin auth")
		}
		auth[p0ProxyPluginID]["accountId"] = ""
		auth[p0ProxyPluginID]["metadata"] = map[string]string{"email": target}
		p0ProxyBindingWrite(t, plugin.AuthPath(), auth)
		provider.ForgetAccounts()
		metadataRaw := p0ProxyDTOReadRaw(t, p0ProxyPluginID)
		if !bytes.Equal(accountIDRaw, metadataRaw) {
			t.Fatal("public provider DTO exposed a change from accountId to metadata.email")
		}

		ops := &p0ProxyGuardIO{t: t, id: p0ProxyPluginID}
		proxy := "http://127.0.0.1:19551"
		if state := p0ProxyPluginAttempt(ops, accountIDRaw, target, proxy); state != "config-observed/health-unverified" || ops.saves != 1 {
			t.Fatalf("unchanged public identity state=%s saves=%d", state, ops.saves)
		}
		before.AccountProxies[target] = proxy

		data, err = os.ReadFile(plugin.AuthPath())
		if err != nil || json.Unmarshal(data, &auth) != nil {
			t.Fatal("cannot reread synthetic plugin auth")
		}
		auth[p0ProxyPluginID]["metadata"] = map[string]string{
			"email": "p0-oauth-metadata-renamed@example.invalid",
		}
		p0ProxyBindingWrite(t, plugin.AuthPath(), auth)
		provider.ForgetAccounts()
		if state := p0ProxyPluginAttempt(ops, metadataRaw, target, "http://127.0.0.1:19552"); state != "conflict" || ops.saves != 1 {
			t.Fatalf("stale metadata identity state=%s saves=%d", state, ops.saves)
		}

		fresh := p0ProxyDTOReadRaw(t, p0ProxyPluginID)
		if state := p0ProxyPluginAttempt(ops, fresh, "p0-oauth-metadata-renamed@example.invalid", "http://127.0.0.1:19552"); state != "rejected" || ops.saves != 1 {
			t.Fatalf("fresh preview with stale metadata mapping state=%s saves=%d", state, ops.saves)
		}
		p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, p0ProxyPluginID))
	})

	t.Run("changed account ID conflicts and a stale proxy mapping blocks rebinding", func(t *testing.T) {
		before, raw, ids := p0ProxyPluginSeed(t, "normal")
		oldOAuth := ""
		for _, id := range ids {
			if id == "p0-oauth@example.invalid" {
				oldOAuth = id
			}
		}
		if oldOAuth == "" {
			t.Fatalf("missing synthetic OAuth identity: %q", ids)
		}
		var auth map[string]map[string]any
		data, err := os.ReadFile(plugin.AuthPath())
		if err != nil || json.Unmarshal(data, &auth) != nil {
			t.Fatal("cannot read synthetic plugin auth")
		}
		auth[p0ProxyPluginID]["accountId"] = "p0-oauth-renamed@example.invalid"
		p0ProxyBindingWrite(t, plugin.AuthPath(), auth)
		provider.ForgetAccounts()

		ops := &p0ProxyGuardIO{t: t, id: p0ProxyPluginID}
		if state := p0ProxyPluginAttempt(ops, raw, oldOAuth, "http://127.0.0.1:19551"); state != "conflict" || ops.saves != 0 {
			t.Fatalf("old public identity state=%s saves=%d", state, ops.saves)
		}
		fresh := p0ProxyDTOReadRaw(t, p0ProxyPluginID)
		var current providerJSON
		if err := json.Unmarshal(fresh, &current); err != nil {
			t.Fatal(err)
		}
		renamed := ""
		for _, login := range current.Account.Logins {
			user := strings.ToLower(strings.TrimSpace(login.User))
			if user == "p0-oauth-renamed@example.invalid" {
				renamed = user
			}
		}
		if renamed == "" {
			t.Fatal("formal GET omitted the changed OAuth account ID")
		}
		if state := p0ProxyPluginAttempt(ops, fresh, renamed, "http://127.0.0.1:19552"); state != "rejected" || ops.saves != 0 {
			t.Fatalf("fresh preview with stale mapping state=%s saves=%d", state, ops.saves)
		}
		p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, p0ProxyPluginID))
	})

	t.Run("duplicate public identity is refused", func(t *testing.T) {
		before, raw, ids := p0ProxyPluginSeed(t, "normal")
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(raw, &fields); err != nil {
			t.Fatal(err)
		}
		var account map[string]json.RawMessage
		if err := json.Unmarshal(fields["account"], &account); err != nil {
			t.Fatal(err)
		}
		var logins []map[string]any
		if err := json.Unmarshal(account["logins"], &logins); err != nil {
			t.Fatal(err)
		}
		logins[1]["user"] = logins[0]["user"]
		account["logins"] = p0ProxyBindingJSON(t, logins)
		fields["account"] = p0ProxyBindingJSON(t, account)
		duplicate := p0ProxyBindingJSON(t, fields)
		ops := &p0ProxyGuardIO{t: t, id: p0ProxyPluginID}
		if state := p0ProxyPluginAttempt(ops, duplicate, ids[0], "http://127.0.0.1:19551"); state != "rejected" || ops.saves != 0 {
			t.Fatalf("duplicate public identity state=%s saves=%d", state, ops.saves)
		}
		p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, p0ProxyPluginID))
	})

	t.Run("removed duplicate slot cannot inherit the base identity mapping", func(t *testing.T) {
		before, _, ids := p0ProxyPluginSeed(t, "duplicate")
		base, slot := "", ""
		for _, id := range ids {
			if p0ProxyPluginGeneratedSlot(id) {
				slot = id
			} else {
				base = id
			}
		}
		if base == "" || slot == "" {
			t.Fatalf("missing base and slot-derived IDs: %q", ids)
		}
		var auth map[string]map[string]any
		data, err := os.ReadFile(plugin.AuthPath())
		if err != nil || json.Unmarshal(data, &auth) != nil {
			t.Fatal("cannot read synthetic plugin auth")
		}
		delete(auth, p0ProxyPluginID)
		p0ProxyBindingWrite(t, plugin.AuthPath(), auth)
		provider.ForgetAccounts()
		current := p0ProxyDTOReadRaw(t, p0ProxyPluginID)
		ops := &p0ProxyGuardIO{t: t, id: p0ProxyPluginID}
		if state := p0ProxyPluginAttempt(ops, current, base, "http://127.0.0.1:19551"); state != "rejected" || ops.saves != 0 {
			t.Fatalf("collapsed slot identity state=%s saves=%d", state, ops.saves)
		}
		after := p0ProxyBindingStored(t, p0ProxyPluginID)
		if len(after.AccountProxies) != len(before.AccountProxies) ||
			after.AccountProxies[base] != before.AccountProxies[base] ||
			after.AccountProxies[slot] != before.AccountProxies[slot] {
			t.Fatal("identity collapse changed or discarded the old proxy mappings")
		}
	})
}
