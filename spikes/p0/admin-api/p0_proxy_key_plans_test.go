package gui

// P0-KeyPlans THROWAWAY qualification only. The ten presets are exercised
// with synthetic keys and plan metadata through the real provider handler.
// No vendor endpoint or model request is used.

import (
	"encoding/json"
	"testing"

	"github.com/yetone/magpie/internal/provider"
)

var p0ProxyKeyPlanPresets = []string{
	"zhipu", "zai", "stepfun", "stepfun-cn", "xiaomi",
	"baidu-qianfan", "tencent-cloud", "huaweicloud", "volcengine", "siliconflow",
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

func TestP0ProxyKeyPlansPreservePlanIdentityAcrossProxySave(t *testing.T) {
	p0ProxyBindingSetup(t)
	for _, preset := range p0ProxyKeyPlanPresets {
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
			p0ProxyBindingEqual(t, before, after)
			if public.AccountProxies[ids[0]] != "http://127.0.0.1:19701" {
				t.Fatalf("public DTO lost primary proxy for %s", preset)
			}
			t.Logf("%s uses public KeyIDs %s/%s and preserves plans %s/%s", preset, ids[0], ids[1], plans[0], plans[1])
		})
	}
}
