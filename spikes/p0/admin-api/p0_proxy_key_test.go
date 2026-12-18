package gui

// P0-Key THROWAWAY qualification only. Key identities come from the public
// KeyList fingerprints. All key values and provider configurations are
// synthetic, and upstream testenv blocks public networking.

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"testing"

	"github.com/yetone/magpie/internal/provider"
)

const p0ProxyKeyPresetID = "p0-proxy-openrouter"

func p0ProxyKeyCandidate(raw []byte, target string) (map[string]any, error) {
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
	if public.ID == "" || public.Account != nil || public.Move != nil ||
		(public.Preset != "" && provider.Preset(public.Preset) == nil) ||
		len(public.KeyList) == 0 {
		return nil, fmt.Errorf("not a listed API-key provider")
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

	known := make(map[string]bool, len(public.KeyList))
	for _, key := range public.KeyList {
		decoded, err := hex.DecodeString(key.ID)
		if err != nil || len(decoded) != 5 || hex.EncodeToString(decoded) != key.ID || known[key.ID] {
			return nil, fmt.Errorf("malformed or duplicate public KeyID")
		}
		known[key.ID] = true
	}
	if !known[target] {
		return nil, fmt.Errorf("target KeyID absent from current public KeyList")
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
		for id, rawValue := range entries {
			var value string
			if !known[id] || json.Unmarshal(rawValue, &value) != nil ||
				value == "" || value != string(bytes.TrimSpace([]byte(value))) {
				return nil, fmt.Errorf("proxy map has an unknown KeyID or noncanonical value")
			}
		}
	}

	var dto p0ProxyDTO
	if json.Unmarshal(raw, &dto) != nil {
		return nil, fmt.Errorf("invalid mapped DTO")
	}
	form := p0ProxyDTOForm(dto, target, "http://127.0.0.1:19451")
	form["preset"] = public.Preset
	form["pinUpstream"], form["unredacted"] = public.PinUpstream, public.Unredacted
	form["countFree"], form["billing"] = public.CountFree, public.Billing
	return form, nil
}

func p0ProxyKeySeed(t *testing.T, preset, explicitModel bool) (provider.Provider, []byte, []string) {
	t.Helper()
	p0ProxyBindingSetup(t)
	if explicitModel {
		p0ProxyDTOSeedList(t, p0ProxyBindingAPI, "p0-key-explicit-model", "p0-key-model-b")
	}
	var p provider.Provider
	if preset {
		var err error
		p, err = provider.FromPreset("openrouter")
		if err != nil {
			t.Fatal(err)
		}
		p.ID, p.Name = p0ProxyKeyPresetID, "P0 synthetic OpenRouter"
		p.Key, p.KeyName = p0ProxyBindingSecrets[13], "P0 first key"
		p.Keys = []provider.KeyAccount{
			{Key: p0ProxyBindingSecrets[14], Name: "P0 second key"},
			{Key: p0ProxyBindingSecrets[15], Name: "P0 disabled key", Off: true},
		}
	} else {
		p = p0ProxyBindingFind(t, p0ProxyBindingAPI)
	}
	p.Off = true // keep all admin actions from refreshing models or using a vendor
	p.Models = nil
	p.NoModels = false
	p.BestInFamily = false
	p.FreeOnly = false
	if explicitModel {
		p.Models = []string{"p0-key-explicit-model"}
	}
	ids := []string{provider.KeyID(p.Key)}
	for _, key := range p.Keys {
		ids = append(ids, provider.KeyID(key.Key))
	}
	p.AccountProxies = map[string]string{
		ids[0]: "http://127.0.0.1:19411",
		ids[1]: "http://127.0.0.1:19412",
		ids[2]: "http://127.0.0.1:19413",
	}
	if err := provider.Save(p); err != nil {
		t.Fatalf("seed synthetic key provider: %v", err)
	}
	provider.ForgetAccounts()
	raw := p0ProxyDTOReadRaw(t, p.ID)
	return p0ProxyBindingStored(t, p.ID), raw, ids
}

func p0ProxyKeyAttempt(ops *p0ProxyGuardIO, reviewed []byte, target string) string {
	return p0ProxyScopeAttemptWithCandidate(ops, reviewed, target, p0ProxyKeyCandidate)
}

func TestP0ProxyKeySupplierScope(t *testing.T) {
	t.Run("public KeyID binds while preserving old and disabled-key proxies", func(t *testing.T) {
		before, raw, ids := p0ProxyKeySeed(t, false, false)
		var public providerJSON
		if err := json.Unmarshal(raw, &public); err != nil {
			t.Fatal(err)
		}
		if len(public.KeyList) != 3 || public.KeyList[0].ID != ids[0] ||
			public.KeyList[1].ID != ids[1] || public.KeyList[2].ID != ids[2] ||
			public.KeyList[2].On || public.AccountProxies[ids[0]] == "" ||
			public.AccountProxies[ids[1]] == "" || public.AccountProxies[ids[2]] == "" {
			t.Fatal("public GET omitted a key identity, disabled key, or seeded proxy")
		}
		if _, err := p0ProxyKeyCandidate(raw, ids[0]); err != nil {
			t.Fatalf("custom KeyID candidate precheck: %v", err)
		}
		ops := &p0ProxyGuardIO{t: t, id: p0ProxyBindingAPI}
		if state := p0ProxyKeyAttempt(ops, raw, ids[0]); state != "config-observed/health-unverified" || ops.saves != 1 {
			t.Fatalf("custom KeyID candidate state=%s saves=%d", state, ops.saves)
		}
		before.AccountProxies[ids[0]] = "http://127.0.0.1:19451"
		p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, p0ProxyBindingAPI))
	})

	t.Run("recognized preset uses the same public KeyID identity", func(t *testing.T) {
		before, raw, ids := p0ProxyKeySeed(t, true, false)
		var public providerJSON
		if err := json.Unmarshal(raw, &public); err != nil {
			t.Fatal(err)
		}
		if public.ID != p0ProxyKeyPresetID || public.Preset != "openrouter" ||
			public.Account != nil || len(public.KeyList) != len(ids) {
			t.Fatal("synthetic preset provider did not expose the expected public shape")
		}
		ops := &p0ProxyGuardIO{t: t, id: p0ProxyKeyPresetID}
		if state := p0ProxyKeyAttempt(ops, raw, ids[1]); state != "config-observed/health-unverified" || ops.saves != 1 {
			t.Fatalf("preset KeyID candidate state=%s saves=%d", state, ops.saves)
		}
		before.AccountProxies[ids[1]] = "http://127.0.0.1:19451"
		p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, p0ProxyKeyPresetID))
	})

	t.Run("disabled key remains a distinct bindable identity when later enabled", func(t *testing.T) {
		before, raw, ids := p0ProxyKeySeed(t, false, false)
		ops := &p0ProxyGuardIO{t: t, id: p0ProxyBindingAPI}
		if state := p0ProxyKeyAttempt(ops, raw, ids[2]); state != "config-observed/health-unverified" || ops.saves != 1 {
			t.Fatalf("disabled KeyID candidate state=%s saves=%d", state, ops.saves)
		}
		before.AccountProxies[ids[2]] = "http://127.0.0.1:19451"
		p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, p0ProxyBindingAPI))

		w := adminDo(t, http.MethodPost, "/keys/on", string(p0ProxyBindingJSON(t, map[string]string{
			"id": p0ProxyBindingAPI, "ref": ids[2],
		})))
		if w.Code != http.StatusOK {
			t.Fatalf("enable disabled synthetic key status %d", w.Code)
		}
		got := p0ProxyBindingStored(t, p0ProxyBindingAPI)
		if got.AccountProxies[ids[2]] != "http://127.0.0.1:19451" ||
			got.AccountProxies[ids[1]] != "http://127.0.0.1:19412" {
			t.Fatal("enabling a key changed its proxy or the sibling key's proxy")
		}
	})

	t.Run("duplicate public KeyID is rejected before save", func(t *testing.T) {
		before, raw, ids := p0ProxyKeySeed(t, false, false)
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(raw, &fields); err != nil {
			t.Fatal(err)
		}
		var keys []map[string]any
		if err := json.Unmarshal(fields["keyList"], &keys); err != nil {
			t.Fatal(err)
		}
		keys[1]["id"] = ids[0]
		fields["keyList"] = p0ProxyBindingJSON(t, keys)
		duplicate := p0ProxyBindingJSON(t, fields)
		ops := &p0ProxyGuardIO{t: t, id: p0ProxyBindingAPI}
		if state := p0ProxyKeyAttempt(ops, duplicate, ids[0]); state != "rejected" || ops.saves != 0 {
			t.Fatalf("duplicate KeyID state=%s saves=%d", state, ops.saves)
		}
		p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, p0ProxyBindingAPI))
	})

	t.Run("reordering keys preserves bindings and stales the prior preview", func(t *testing.T) {
		before, raw, ids := p0ProxyKeySeed(t, false, false)
		w := adminDo(t, http.MethodPost, "/keys/use", string(p0ProxyBindingJSON(t, map[string]string{
			"id": p0ProxyBindingAPI, "ref": ids[1],
		})))
		if w.Code != http.StatusOK {
			t.Fatalf("select synthetic key status %d", w.Code)
		}
		afterOrder := p0ProxyBindingStored(t, p0ProxyBindingAPI)
		if afterOrder.Key != p0ProxyBindingSecrets[1] ||
			afterOrder.AccountProxies[ids[0]] != before.AccountProxies[ids[0]] ||
			afterOrder.AccountProxies[ids[1]] != before.AccountProxies[ids[1]] {
			t.Fatal("key ordering changed identity-based proxy bindings")
		}
		ops := &p0ProxyGuardIO{t: t, id: p0ProxyBindingAPI}
		if state := p0ProxyKeyAttempt(ops, raw, ids[0]); state != "conflict" || ops.saves != 0 {
			t.Fatalf("stale ordered KeyList state=%s saves=%d", state, ops.saves)
		}
		fresh := p0ProxyDTOReadRaw(t, p0ProxyBindingAPI)
		if state := p0ProxyKeyAttempt(ops, fresh, ids[0]); state != "config-observed/health-unverified" || ops.saves != 1 {
			t.Fatalf("fresh ordered KeyList state=%s saves=%d", state, ops.saves)
		}
		afterOrder.AccountProxies[ids[0]] = "http://127.0.0.1:19451"
		p0ProxyBindingEqual(t, afterOrder, p0ProxyBindingStored(t, p0ProxyBindingAPI))
	})

	t.Run("removed key loses its proxy and its stale identity is rejected", func(t *testing.T) {
		before, raw, ids := p0ProxyKeySeed(t, false, false)
		w := adminDo(t, http.MethodPost, "/keys/remove", string(p0ProxyBindingJSON(t, map[string]string{
			"id": p0ProxyBindingAPI, "ref": ids[1],
		})))
		if w.Code != http.StatusOK {
			t.Fatalf("remove synthetic key status %d", w.Code)
		}
		afterRemove := p0ProxyBindingStored(t, p0ProxyBindingAPI)
		if _, ok := afterRemove.AccountProxies[ids[1]]; ok ||
			afterRemove.AccountProxies[ids[0]] != before.AccountProxies[ids[0]] ||
			afterRemove.AccountProxies[ids[2]] != before.AccountProxies[ids[2]] {
			t.Fatal("key removal did not prune only the removed KeyID's proxy")
		}
		ops := &p0ProxyGuardIO{t: t, id: p0ProxyBindingAPI}
		if state := p0ProxyKeyAttempt(ops, raw, ids[1]); state != "conflict" || ops.saves != 0 {
			t.Fatalf("removed KeyID state=%s saves=%d", state, ops.saves)
		}
		fresh := p0ProxyDTOReadRaw(t, p0ProxyBindingAPI)
		if state := p0ProxyKeyAttempt(ops, fresh, ids[0]); state != "config-observed/health-unverified" || ops.saves != 1 {
			t.Fatalf("remaining KeyID state=%s saves=%d", state, ops.saves)
		}
		afterRemove.AccountProxies[ids[0]] = "http://127.0.0.1:19451"
		p0ProxyBindingEqual(t, afterRemove, p0ProxyBindingStored(t, p0ProxyBindingAPI))
	})

	t.Run("rotation moves the old proxy to the new public KeyID", func(t *testing.T) {
		before, raw, ids := p0ProxyKeySeed(t, false, false)
		rotated := p0ProxyBindingSecrets[12]
		w := adminDo(t, http.MethodPost, "/keys/replace", string(p0ProxyBindingJSON(t, map[string]string{
			"id": p0ProxyBindingAPI, "ref": ids[1], "key": rotated,
		})))
		if w.Code != http.StatusOK {
			t.Fatalf("rotate synthetic key status %d", w.Code)
		}
		newID := provider.KeyID(rotated)
		afterRotation := p0ProxyBindingStored(t, p0ProxyBindingAPI)
		if newID == ids[1] || afterRotation.AccountProxies[newID] != before.AccountProxies[ids[1]] {
			t.Fatal("key rotation did not transfer the proxy to the new KeyID")
		}
		if _, ok := afterRotation.AccountProxies[ids[1]]; ok ||
			afterRotation.AccountProxies[ids[0]] != before.AccountProxies[ids[0]] ||
			afterRotation.AccountProxies[ids[2]] != before.AccountProxies[ids[2]] {
			t.Fatal("key rotation changed a sibling proxy or retained the old KeyID")
		}
		ops := &p0ProxyGuardIO{t: t, id: p0ProxyBindingAPI}
		if state := p0ProxyKeyAttempt(ops, raw, ids[1]); state != "conflict" || ops.saves != 0 {
			t.Fatalf("pre-rotation KeyID state=%s saves=%d", state, ops.saves)
		}
		fresh := p0ProxyDTOReadRaw(t, p0ProxyBindingAPI)
		if state := p0ProxyKeyAttempt(ops, fresh, newID); state != "config-observed/health-unverified" || ops.saves != 1 {
			t.Fatalf("rotated KeyID state=%s saves=%d", state, ops.saves)
		}
		afterRotation.AccountProxies[newID] = "http://127.0.0.1:19451"
		p0ProxyBindingEqual(t, afterRotation, p0ProxyBindingStored(t, p0ProxyBindingAPI))
	})

	t.Run("explicit model selection is rejected without save", func(t *testing.T) {
		before, raw, ids := p0ProxyKeySeed(t, false, true)
		var public p0ProxyDTO
		if err := json.Unmarshal(raw, &public); err != nil {
			t.Fatal(err)
		}
		if len(public.Chosen) != 1 || public.Chosen[0] != "p0-key-explicit-model" {
			t.Fatalf("formal GET did not expose explicit model selection: %v", public.Chosen)
		}
		ops := &p0ProxyGuardIO{t: t, id: p0ProxyBindingAPI}
		if state := p0ProxyKeyAttempt(ops, raw, ids[0]); state != "rejected" || ops.saves != 0 {
			t.Fatalf("explicit model candidate state=%s saves=%d", state, ops.saves)
		}
		p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, p0ProxyBindingAPI))
	})
}
