package gui

// P0-B component experiment: edit payloads below originate ONLY in the formal
// GET providers DTO. Stored/Find are used to seed fixtures and as test oracles,
// never to populate p0ProxyDTOForm. This is not a production adapter.

import (
	"encoding/json"
	"net/http"
	"reflect"
	"slices"
	"testing"

	"github.com/yetone/magpie/internal/catalog"
	"github.com/yetone/magpie/internal/provider"
)

type p0ProxyDTOModel struct {
	ID string `json:"id"`
	On bool   `json:"on"`
}

type p0ProxyDTO struct {
	ID             string            `json:"id"`
	Name           string            `json:"name"`
	Chat           string            `json:"chat"`
	Responses      string            `json:"responses"`
	Anthropic      string            `json:"anthropic"`
	Gemini         string            `json:"gemini"`
	Headers        map[string]string `json:"headers"`
	Fallback       []string          `json:"fallback"`
	Unlisted       bool              `json:"unlisted"`
	NoModels       bool              `json:"noModels"`
	BestInFamily   bool              `json:"bestInFamily"`
	FreeOnly       bool              `json:"freeOnly"`
	Chosen         []string          `json:"chosen"`
	Models         []p0ProxyDTOModel `json:"models"`
	AccountProxies map[string]string `json:"accountProxies"`
	KeyList        []struct {
		ID string `json:"id"`
	} `json:"keyList"`
	Account *struct {
		Logins []struct {
			User string `json:"user"`
		} `json:"logins"`
	} `json:"account"`
}

func p0ProxyDTOReadRaw(t *testing.T, id string) json.RawMessage {
	t.Helper()
	w := adminDo(t, http.MethodGet, "/providers", "")
	if w.Code != http.StatusOK {
		t.Fatalf("formal GET providers status %d", w.Code)
	}
	p0ProxyBindingNoSecrets(t, w.Body.String())
	var list struct {
		Providers []json.RawMessage `json:"providers"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	for _, raw := range list.Providers {
		var identity struct{ ID string }
		if err := json.Unmarshal(raw, &identity); err != nil {
			t.Fatal(err)
		}
		if identity.ID == id {
			return raw
		}
	}
	t.Fatal("formal providers DTO omitted fixture")
	return nil
}

func p0ProxyDTORead(t *testing.T, id string) p0ProxyDTO {
	t.Helper()
	var out p0ProxyDTO
	if err := json.Unmarshal(p0ProxyDTOReadRaw(t, id), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// An intentionally explicit reconstruction policy: copy only named edit
// fields, use the public chosen array (not display On flags), retain noModels,
// copy the COMPLETE public
// proxy map and replace one public account/key identifier. There is no hidden
// configuration read and no casting the display DTO to provider.Provider.
func p0ProxyDTOForm(p p0ProxyDTO, target, proxy string) map[string]any {
	models := append([]string{}, p.Chosen...)
	proxies := map[string]string{}
	for key, value := range p.AccountProxies {
		proxies[key] = value
	}
	proxies[target] = proxy
	return map[string]any{
		"id": p.ID, "name": p.Name, "chat": p.Chat, "responses": p.Responses,
		"anthropic": p.Anthropic, "gemini": p.Gemini, "headers": p.Headers,
		"fallback": p.Fallback, "unlisted": p.Unlisted, "models": models,
		"noModels": p.NoModels, "bestInFamily": p.BestInFamily, "freeOnly": p.FreeOnly,
		"accountProxies": proxies,
	}
}

func p0ProxyDTOTarget(t *testing.T, p p0ProxyDTO) string {
	t.Helper()
	if p.Account != nil && len(p.Account.Logins) > 0 {
		// The fixture uses normalized lowercase emails; a production system
		// still needs the upstream normalization/identity compatibility rule.
		return p.Account.Logins[0].User
	}
	if len(p.KeyList) > 0 {
		return p.KeyList[0].ID
	}
	t.Fatal("public DTO exposes no bindable identifier")
	return ""
}

func p0ProxyDTOIDs(ms []catalog.Model) []string {
	ids := make([]string, 0, len(ms))
	for _, m := range ms {
		ids = append(ids, m.ID)
	}
	return ids
}

func p0ProxyDTOSeedList(t *testing.T, id string, ids ...string) {
	t.Helper()
	p := p0ProxyBindingFind(t, id) // fixture setup only, never form input
	models := make([]catalog.Model, 0, len(ids))
	for _, mid := range ids {
		models = append(models, catalog.Model{ID: mid, Name: mid})
	}
	if err := catalog.SaveLive(id, p.Chat, models); err != nil {
		t.Fatal(err)
	}
}

func p0ProxyDTOSeedNativeCatalogs(t *testing.T) {
	t.Helper()
	// Test-owned, offline catalog inputs, not a vendor fetch or product run.
	p0ProxyBindingWrite(t, catalog.CachePath(), map[string]any{
		"anthropic": map[string]any{"id": "anthropic", "name": "P0 Anthropic", "models": map[string]any{
			"p0-dto-claude-a": map[string]any{"id": "p0-dto-claude-a", "name": "P0 Claude A"},
			"p0-dto-claude-b": map[string]any{"id": "p0-dto-claude-b", "name": "P0 Claude B"},
		}},
	})
	p0ProxyBindingWrite(t, catalog.CodexModelsCache(), map[string]any{"models": []map[string]any{
		{"slug": "p0-dto-codex-a", "display_name": "P0 Codex A", "visibility": "list"},
		{"slug": "p0-dto-codex-b", "display_name": "P0 Codex B", "visibility": "list"},
	}})
	catalog.Reset()
	t.Cleanup(catalog.Reset)
	provider.ForgetAccounts()
}

func TestP0ProxyDTONarrowRoutesDoNotExposeAccountProxySetter(t *testing.T) {
	p0ProxyBindingSetup(t)
	before := p0ProxyBindingStored(t, p0ProxyBindingAPI)
	for _, path := range []string{
		"/provider/settings", "/provider/proxy", "/provider/accountproxy",
		"/provider/accountproxies", "/keys/proxy", "/login/proxy", "/settings",
	} {
		body := map[string]any{"id": p0ProxyBindingAPI, "accountProxies": map[string]string{
			provider.KeyID(p0ProxyBindingSecrets[0]): "http://127.0.0.1:19201",
		}}
		w := adminDo(t, http.MethodPost, path, string(p0ProxyBindingJSON(t, body)))
		if w.Code != http.StatusNotFound {
			t.Errorf("%s status %d, want 404; re-audit upstream narrow routes", path, w.Code)
		}
	}
	// A real narrow, whitelisted mutator ignores unrelated edit fields; it
	// cannot be repurposed into a proxy setter by adding accountProxies.
	w := adminDo(t, http.MethodPost, "/provider/name", string(p0ProxyBindingJSON(t, map[string]any{
		"id": before.ID, "model": "p0-model-a", "modelName": "", "accountProxies": map[string]string{
			provider.KeyID(p0ProxyBindingSecrets[0]): "http://127.0.0.1:19201",
		},
	})))
	if w.Code != http.StatusOK {
		t.Fatalf("whitelisted name operation status %d", w.Code)
	}
	p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, p0ProxyBindingAPI))
	t.Log("audited admin whitelist + keys/login handler branches: no existing proxy-only setter found; candidate paths return 404")
}

func TestP0ProxyDTOPublicOnlyEditMatrix(t *testing.T) {
	for _, id := range []string{"codex", "claude", p0ProxyBindingAPI} {
		for _, mode := range []string{"automatic", "none", "explicit", "unknown"} {
			t.Run(id+"/"+mode, func(t *testing.T) {
				p0ProxyBindingSetup(t)
				p0ProxyDTOSeedNativeCatalogs(t)
				if id == p0ProxyBindingAPI {
					p0ProxyDTOSeedList(t, id, "p0-dto-model-a", "p0-dto-model-b")
				}
				seed := p0ProxyBindingStored(t, id) // seed/oracle only
				seed.Models, seed.NoModels = nil, false
				switch mode {
				case "none":
					seed.NoModels = true
				case "explicit":
					available := p0ProxyBindingFind(t, id).Available()
					if len(available) == 0 {
						t.Fatal("fixture needs a listed model")
					}
					seed.Models = []string{available[0].ID}
				case "unknown":
					seed.Models = []string{"p0-dto-unknown-model"}
				}
				if err := provider.Save(seed); err != nil {
					t.Fatal(err)
				}
				before := p0ProxyBindingStored(t, id)
				public := p0ProxyDTORead(t, id)
				target := p0ProxyDTOTarget(t, public)
				form := p0ProxyDTOForm(public, target, "http://127.0.0.1:19201")
				p0ProxyBindingSave(t, form, http.StatusOK)
				after := p0ProxyBindingStored(t, id)
				before.AccountProxies = form["accountProxies"].(map[string]string)
				p0ProxyBindingEqual(t, before, after)
				if !reflect.DeepEqual(p0ProxyBindingPublicReadback(t, id), before.AccountProxies) {
					t.Fatal("formal public proxy readback mismatched expected map")
				}
			})
		}
	}
}

func TestP0ProxyDTOChosenDistinguishesAutomaticFromExplicitAll(t *testing.T) {
	p0ProxyBindingSetup(t)
	id := p0ProxyBindingAPI
	p0ProxyDTOSeedList(t, id, "p0-dto-model-a", "p0-dto-model-b")
	seed := p0ProxyBindingStored(t, id) // all internal reads below are seeds/oracles
	seed.Models, seed.NoModels = nil, false
	if err := provider.Save(seed); err != nil {
		t.Fatal(err)
	}
	autoRaw := p0ProxyDTOReadRaw(t, id)
	seed.Models = []string{"p0-dto-model-a", "p0-dto-model-b"}
	if err := provider.Save(seed); err != nil {
		t.Fatal(err)
	}
	allRaw := p0ProxyDTOReadRaw(t, id)
	var a, b map[string]json.RawMessage
	_ = json.Unmarshal(autoRaw, &a)
	_ = json.Unmarshal(allRaw, &b)
	if reflect.DeepEqual(a["chosen"], b["chosen"]) {
		t.Fatal("expected public chosen to distinguish automatic from explicit-all")
	}
	delete(a, "chosen")
	delete(b, "chosen")
	if !reflect.DeepEqual(a, b) {
		t.Fatal("fixture has additional DTO differences beyond chosen")
	}
	t.Log("positive evidence: models display is identical, but chosen=[] versus chosen=[A,B] distinguishes automatic from explicit-all")
}

func TestP0ProxyDTOExpandedChosenLosesRawPickProvenance(t *testing.T) {
	p0ProxyBindingSetup(t)
	id := p0ProxyBindingAPI
	p0ProxyDTOSeedList(t, id, "p0-dto-model-a")
	seed := p0ProxyBindingStored(t, id) // setup/oracle only
	seed.Models, seed.NoModels = []string{"p0-dto-model-a"}, false
	if err := provider.Save(seed); err != nil {
		t.Fatal(err)
	}
	// B appeared since the user picked every model in the old [A] list.
	// withNewlyListed exposes B beside A and expands public chosen to [B,A].
	p0ProxyDTOSeedList(t, id, "p0-dto-model-b", "p0-dto-model-a")
	before := p0ProxyBindingStored(t, id)
	beforeRaw := p0ProxyDTOReadRaw(t, id)
	public := p0ProxyDTORead(t, id)
	if !reflect.DeepEqual(public.Chosen, []string{"p0-dto-model-b", "p0-dto-model-a"}) || !reflect.DeepEqual(before.Models, []string{"p0-dto-model-a"}) {
		t.Fatal("fixture did not separate raw picks from expanded public chosen")
	}
	target := p0ProxyDTOTarget(t, public)
	// Even a nominal no-op proxy edit using only GET values materializes B.
	form := p0ProxyDTOForm(public, target, public.AccountProxies[target])
	p0ProxyBindingSave(t, form, http.StatusOK)
	after := p0ProxyBindingStored(t, id)
	afterRaw := p0ProxyDTOReadRaw(t, id)
	var a, b map[string]json.RawMessage
	_ = json.Unmarshal(beforeRaw, &a)
	_ = json.Unmarshal(afterRaw, &b)
	if !reflect.DeepEqual(a, b) {
		for key, value := range a {
			if !reflect.DeepEqual(value, b[key]) {
				t.Errorf("full provider DTO changed at field %s", key)
			}
		}
		t.Fatal("full DTO collision did not hold")
	}
	if !reflect.DeepEqual(after.Models, public.Chosen) || reflect.DeepEqual(before.PickedFrom, after.PickedFrom) {
		t.Fatal("expected materialized raw Models and updated PickedFrom baseline")
	}
	before.Models, before.PickedFrom = after.Models, after.PickedFrom
	p0ProxyBindingEqual(t, before, after)
	// Now B disappears again. Materialized B remains an explicit custom
	// pick, whereas the user's original [A] setting no longer exposes B.
	p0ProxyDTOSeedList(t, id, "p0-dto-model-a")
	materialized := p0ProxyDTOIDs(p0ProxyBindingFind(t, id).Exposed())
	seed.Models = []string{"p0-dto-model-a"}
	if err := provider.Save(seed); err != nil {
		t.Fatal(err)
	}
	original := p0ProxyDTOIDs(p0ProxyBindingFind(t, id).Exposed())
	if !slices.Contains(materialized, "p0-dto-model-b") || slices.Contains(original, "p0-dto-model-b") {
		t.Fatal("expected observable removed-model difference between original and materialized picks")
	}
	t.Log("NON-INVERTIBLE: full provider DTO including chosen is identical before/after no-op edit, but raw Models/PickedFrom changed; after B disappears only materialized state still exposes B")
}
