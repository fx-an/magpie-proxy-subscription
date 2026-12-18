package gui

// P0-KeyPlans THROWAWAY qualification only. The ten presets in the fixed
// source are exercised with synthetic keys and plan metadata through the
// real provider handler. New multi-region KeyPlans presets are included when
// the source under test adds them. No vendor endpoint or model request is used.

import (
	"encoding/json"
	"net/http"
	"reflect"
	"testing"

	"github.com/yetone/magpie/internal/provider"
)

var p0ProxyKeyPlanPresets = []string{
	"zhipu", "zai", "stepfun", "stepfun-cn", "xiaomi",
	"baidu-qianfan", "tencent-cloud", "huaweicloud", "volcengine", "siliconflow",
}

func p0ProxyKeyPlanPresetsForSource() []string {
	presets := append([]string(nil), p0ProxyKeyPlanPresets...)
	if p := provider.Preset("modelscope"); p != nil && p.KeyPlans && len(p.Regions) >= 2 {
		presets = append(presets, "modelscope")
	}
	return presets
}

func p0ProxyKeyPlanSeed(t *testing.T, preset string) (provider.Provider, []byte, []string, []string) {
	t.Helper()
	p := provider.Preset(preset)
	if p == nil || !p.KeyPlans || len(p.Regions) < 2 {
		t.Fatalf("preset %q is not a multi-region KeyPlans preset", preset)
	}
	first, second := p.Regions[0].ID, p.Regions[1].ID
	id := "p0-key-plan-" + preset
	keyA := "p0-" + preset + "-primary-key-0123456789abcdef"
	keyB := "p0-" + preset + "-secondary-key-0123456789abcdef"
	synthetic, err := provider.FromPreset(preset)
	if err != nil {
		t.Fatalf("FromPreset(%q): %v", preset, err)
	}
	synthetic.ID, synthetic.Name = id, "P0 synthetic "+preset
	synthetic.Key = keyA
	synthetic.KeyPlan = first
	synthetic.Keys = []provider.KeyAccount{
		{Key: keyB, Name: "P0 secondary", Plan: second},
	}
	synthetic.AccountProxies = map[string]string{
		provider.KeyID(keyA): "http://127.0.0.1:19701",
		provider.KeyID(keyB): "http://127.0.0.1:19702",
	}
	// Newer Magpie versions persist accountAdded for per-Key model
	// overrides. Inject it through JSON so this overlay still compiles
	// against the older fixed fixture where the field does not exist.
	if _, supported := reflect.TypeOf(synthetic).FieldByName("AccountAdded"); supported {
		var fields map[string]json.RawMessage
		encoded, err := json.Marshal(synthetic)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(encoded, &fields); err != nil {
			t.Fatal(err)
		}
		added, err := json.Marshal(map[string][]string{provider.KeyID(keyB): {"p0-key-plan-added-model"}})
		if err != nil {
			t.Fatal(err)
		}
		fields["accountAdded"] = added
		encoded, err = json.Marshal(fields)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(encoded, &synthetic); err != nil {
			t.Fatal(err)
		}
	}
	synthetic.Off = true
	synthetic.Models, synthetic.NoModels = nil, false
	synthetic.BestInFamily, synthetic.FreeOnly = false, false
	if err := provider.Save(synthetic); err != nil {
		t.Fatalf("seed %s: %v", preset, err)
	}
	provider.ForgetAccounts()
	return p0ProxyBindingStored(t, id), p0ProxyDTOReadRaw(t, id),
		[]string{provider.KeyID(keyA), provider.KeyID(keyB)}, []string{first, second}
}

// Edited is an upstream sync-conflict timestamp added after the pinned
// fixture. A proxy-only admin save in current upstream legitimately updates
// it. Compare every other persisted field exactly, including secrets without
// printing values, so the probe remains meaningful across both source versions.
func p0ProxyKeyPlanEqual(t *testing.T, want, got provider.Provider) {
	t.Helper()
	var a, b map[string]json.RawMessage
	if err := json.Unmarshal(p0ProxyBindingJSON(t, want), &a); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(p0ProxyBindingJSON(t, got), &b); err != nil {
		t.Fatal(err)
	}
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

func TestP0ProxyKeyPlansPreservePlanIdentityAcrossProxySave(t *testing.T) {
	p0ProxyBindingSetup(t)
	for _, preset := range p0ProxyKeyPlanPresetsForSource() {
		t.Run(preset, func(t *testing.T) {
			before, raw, ids, plans := p0ProxyKeyPlanSeed(t, preset)
			var public providerJSON
			if err := json.Unmarshal(raw, &public); err != nil {
				t.Fatal(err)
			}
			if public.Preset != preset || len(public.KeyList) != 2 {
				t.Fatalf("public DTO preset=%q keys=%d, want %q and 2", public.Preset, len(public.KeyList), preset)
			}
			ops := &p0ProxyGuardIO{t: t, id: before.ID}
			if state := p0ProxyKeyAttempt(ops, raw, ids[1]); state != "config-observed/health-unverified" || ops.saves != 1 {
				t.Fatalf("KeyPlans candidate state=%s saves=%d", state, ops.saves)
			}
			after := p0ProxyBindingStored(t, before.ID)
			before.AccountProxies[ids[1]] = "http://127.0.0.1:19451"
			if after.KeyPlan != plans[0] || len(after.Keys) != 1 || after.Keys[0].Plan != plans[1] {
				t.Fatalf("preset %s lost plan metadata: primary=%q secondary=%q", preset, after.KeyPlan, func() string {
					if len(after.Keys) == 0 {
						return ""
					}
					return after.Keys[0].Plan
				}())
			}
			p0ProxyKeyPlanEqual(t, before, after)
			if _, tracked := reflect.TypeOf(after).FieldByName("Edited"); tracked {
				var beforeFields, afterFields map[string]json.RawMessage
				if err := json.Unmarshal(p0ProxyBindingJSON(t, before), &beforeFields); err != nil {
					t.Fatal(err)
				}
				if err := json.Unmarshal(p0ProxyBindingJSON(t, after), &afterFields); err != nil {
					t.Fatal(err)
				}
				if len(afterFields["edited"]) == 0 || reflect.DeepEqual(beforeFields["edited"], afterFields["edited"]) {
					t.Fatalf("%s user-edit timestamp was not advanced after the proxy change", preset)
				}
			}
			if _, supported := reflect.TypeOf(after).FieldByName("AccountAdded"); supported {
				if !after.AccountServes(ids[1], "p0-key-plan-added-model") || after.AccountServes(ids[0], "p0-key-plan-added-model") {
					t.Fatalf("%s per-Key added model was not retained for its owning Key alone", preset)
				}
				t.Logf("%s preserves the newer per-Key AccountAdded override", preset)
			} else {
				t.Logf("%s fixed source predates per-Key AccountAdded", preset)
			}
			if public.AccountProxies[ids[0]] != "http://127.0.0.1:19701" {
				t.Fatalf("public DTO lost primary proxy for %s", preset)
			}
			t.Logf("%s uses public KeyIDs %s/%s and preserves plans %s/%s", preset, ids[0], ids[1], plans[0], plans[1])
		})
	}
}

func TestP0ProxyKeyPlansAccountAddedFollowsKeyRotation(t *testing.T) {
	p0ProxyBindingSetup(t)
	// This probe is about saved KeyID state, not gateway quota-rest
	// notification. Keep the unrelated local HTTP callback inert.
	oldLiftRests := liftRests
	liftRests = func([]string) {}
	t.Cleanup(func() { liftRests = oldLiftRests })
	for _, preset := range p0ProxyKeyPlanPresetsForSource() {
		t.Run(preset, func(t *testing.T) {
			before, _, ids, plans := p0ProxyKeyPlanSeed(t, preset)
			rotated := "p0-" + preset + "-rotated-key-0123456789abcdef"
			w := adminDo(t, http.MethodPost, "/keys/replace", string(p0ProxyBindingJSON(t, map[string]string{
				"id": before.ID, "ref": ids[1], "key": rotated,
			})))
			if w.Code != http.StatusOK {
				t.Fatalf("rotate %s secondary Key status %d", preset, w.Code)
			}
			newID := provider.KeyID(rotated)
			after := p0ProxyBindingStored(t, before.ID)
			if len(after.Keys) != 1 || after.Keys[0].Key != rotated || after.Keys[0].Plan != plans[1] ||
				after.KeyPlan != plans[0] {
				t.Fatalf("%s rotation changed Key order or plan metadata", preset)
			}
			if after.AccountProxies[newID] != before.AccountProxies[ids[1]] ||
				after.AccountProxies[ids[0]] != before.AccountProxies[ids[0]] {
				t.Fatalf("%s rotation did not move only the target Key proxy", preset)
			}
			if _, ok := after.AccountProxies[ids[1]]; ok {
				t.Fatalf("%s rotation retained proxy under the old KeyID", preset)
			}
			if _, supported := reflect.TypeOf(after).FieldByName("AccountAdded"); supported {
				if !after.AccountServes(newID, "p0-key-plan-added-model") ||
					after.AccountServes(ids[1], "p0-key-plan-added-model") ||
					after.AccountServes(ids[0], "p0-key-plan-added-model") {
					t.Fatalf("%s rotation did not move the extra model to the new KeyID alone", preset)
				}
				var stored struct {
					AccountAdded map[string][]string `json:"accountAdded"`
				}
				if err := json.Unmarshal(p0ProxyBindingJSON(t, after), &stored); err != nil {
					t.Fatal(err)
				}
				if len(stored.AccountAdded) != 1 ||
					!reflect.DeepEqual(stored.AccountAdded[newID], []string{"p0-key-plan-added-model"}) {
					t.Fatalf("%s persisted extra-model map did not follow KeyID rotation", preset)
				}
			}
			t.Logf("%s rotated KeyID %s to %s with its stored proxy and plan", preset, ids[1], newID)
		})
	}
}

func TestP0ProxyKeyPlansPreviewConflictAndEndpointSelection(t *testing.T) {
	p0ProxyBindingSetup(t)
	for _, preset := range p0ProxyKeyPlanPresetsForSource() {
		t.Run(preset, func(t *testing.T) {
			before, raw, ids, plans := p0ProxyKeyPlanSeed(t, preset)
			keys := append([]provider.KeyAccount{{Key: before.Key, Plan: before.KeyPlan}}, before.Keys...)
			if len(keys) != 2 {
				t.Fatalf("seeded %s has %d keys", preset, len(keys))
			}
			presetDef := provider.Preset(preset)
			for i, key := range keys {
				var region *provider.Region
				for j := range presetDef.Regions {
					if presetDef.Regions[j].ID == plans[i] {
						region = &presetDef.Regions[j]
						break
					}
				}
				if region == nil {
					t.Fatalf("missing %s region %q", preset, plans[i])
				}
				got := before.WithKey(key)
				if got.Chat != region.Chat || got.Responses != region.Responses || got.Anthropic != region.Anthropic {
					t.Errorf("%s key %s endpoints = %q %q %q, want %q %q %q", preset, ids[i],
						got.Chat, got.Responses, got.Anthropic, region.Chat, region.Responses, region.Anthropic)
				}
			}

			w := adminDo(t, http.MethodPost, "/keys/plan", string(p0ProxyBindingJSON(t, map[string]string{
				"id": before.ID, "ref": ids[1], "plan": plans[0],
			})))
			if w.Code != http.StatusOK {
				t.Fatalf("change %s secondary plan status %d", preset, w.Code)
			}
			ops := &p0ProxyGuardIO{t: t, id: before.ID}
			if state := p0ProxyKeyAttempt(ops, raw, ids[1]); state != "conflict" || ops.saves != 0 {
				t.Fatalf("%s stale plan preview state=%s saves=%d", preset, state, ops.saves)
			}
			afterPlan := p0ProxyBindingStored(t, before.ID)
			if len(afterPlan.Keys) != 1 || afterPlan.Keys[0].Plan != "" {
				t.Fatalf("%s plan change was not normalized to the provider's own plan", preset)
			}
			t.Logf("%s endpoint selection and stale-plan conflict verified", preset)
		})
	}
}
