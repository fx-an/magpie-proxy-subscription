package gui

// P0-E THROWAWAY ONLY. No mode transition is offered or recommended to users.
// A/B/C/D predicates remain unchanged. Only synthetic sandbox files are touched.

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yetone/magpie/internal/provider"
)

func p0ProxyIsolatedCandidate(raw []byte, target string) (map[string]any, error) {
	form, err := p0ProxyScopeCandidate(raw, target)
	if err != nil {
		return nil, err
	}
	var fields map[string]json.RawMessage
	_ = json.Unmarshal(raw, &fields)
	if string(fields["id"]) != `"claude"` || string(bytes.TrimSpace(fields["isolated"])) != "true" {
		return nil, fmt.Errorf("E requires existing public Claude isolated=true")
	}
	return form, nil // isolated is NOT sent; the handler keeps its old value
}

func p0ProxyIsolatedAttempt(ops *p0ProxyGuardIO, reviewed []byte, target string) string {
	form, err := p0ProxyIsolatedCandidate(reviewed, target)
	if err != nil {
		return "rejected"
	}
	now := p0ProxyDTOReadRaw(ops.t, ops.id)
	if _, err := p0ProxyIsolatedCandidate(now, target); err != nil || !p0ProxyGuardJSONEqual(p0ProxyScopeSnapshot(ops.t, reviewed), p0ProxyScopeSnapshot(ops.t, now)) {
		return "conflict"
	}
	w, err := ops.save(form)
	if err != nil || w.Code != http.StatusOK || ops.readAfterFail {
		return "unknown"
	}
	var expected map[string]json.RawMessage
	_ = json.Unmarshal(reviewed, &expected)
	expected["accountProxies"] = p0ProxyBindingJSON(ops.t, form["accountProxies"])
	after := p0ProxyDTOReadRaw(ops.t, ops.id)
	if _, err := p0ProxyIsolatedCandidate(after, target); err != nil || !p0ProxyGuardJSONEqual(p0ProxyScopeSnapshot(ops.t, p0ProxyBindingJSON(ops.t, expected)), p0ProxyScopeSnapshot(ops.t, after)) {
		return "unknown" // one dispatch, no retry or compensating mode change
	}
	return "config-observed/health-unverified"
}

func p0ProxyIsolatedSeed(t *testing.T, rich bool) (provider.Provider, []byte, string) {
	t.Helper()
	seed := p0ProxyScopeSeed(t, "claude", rich)
	seed.Isolated = true    // synthetic fixture SETUP, never an adapter action
	seed.SwitchOnly = false // the standard isolated mode disallows SwitchOnly
	if err := provider.Save(seed); err != nil {
		t.Fatal(err)
	}
	stored := p0ProxyBindingStored(t, "claude")
	if !stored.Isolated || stored.SwitchOnly {
		t.Fatal("compatible isolated=true/SwitchOnly=false seed did not persist")
	}
	full := p0ProxyDTOReadRaw(t, "claude")
	var original providerJSON
	_ = json.Unmarshal(full, &original)
	if original.Account == nil {
		t.Fatal("full isolated fixture has no public account")
	}
	heldLapsed := false
	for _, login := range original.Account.Logins {
		if login.User == "p0-claude-a@example.invalid" && login.Lapsed != "" {
			heldLapsed = true
		}
	}
	if !heldLapsed {
		t.Fatal("complete A+B isolated fixture must expose CLI-held A as lapsed")
	}
	// Actual full GET negative, not a display mutation: D and E both refuse
	// the whole provider even when the intended target B itself is usable.
	for _, attempt := range []func(*p0ProxyGuardIO, []byte, string) string{p0ProxyScopeAttempt, p0ProxyIsolatedAttempt} {
		ops := &p0ProxyGuardIO{t: t, id: "claude"}
		if state := attempt(ops, full, "p0-claude-b@example.invalid"); state != "rejected" || ops.saves != 0 {
			t.Fatalf("full isolated A+B must refuse: %s/%d", state, ops.saves)
		}
	}
	p0ProxyBindingEqual(t, stored, p0ProxyBindingStored(t, "claude"))
	// Standard remembered Magpie sign-in B is distinct from synthetic CLI A.
	// A is held by CLI; isolated mode correctly marks that remembered copy
	// lapsed. D rejects ANY lapsed login, so it must not be smuggled through.
	// Seed only B in this separate fixture's actual saved-login store, leaving
	// CLI A's synthetic profile/credentials intact for the later race witness.
	path := filepath.Join(filepath.Dir(provider.Path()), "logins.json")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var logins []map[string]json.RawMessage
	if err := json.Unmarshal(data, &logins); err != nil {
		t.Fatal(err)
	}
	kept := []map[string]json.RawMessage{}
	for _, login := range logins {
		if string(login["agent"]) != `"claude"` || string(login["user"]) == `"p0-claude-b@example.invalid"` {
			kept = append(kept, login)
		}
		if string(login["agent"]) == `"claude"` && string(login["user"]) == `"p0-claude-b@example.invalid"` {
			if string(login["held"]) == "true" {
				t.Fatal("B must be a separate Magpie sign-in, not CLI-held")
			}
			// Seed B's independent standard directory too; no CLI execution
			// is needed. Pinned claude_dirs.go:33-40 defines this layout.
			sum := sha256.Sum256([]byte("p0-claude-b@example.invalid"))
			dir := filepath.Join(filepath.Dir(provider.Path()), "claude-accounts", fmt.Sprintf("%x", sum[:])[:16])
			p0ProxyBindingWrite(t, filepath.Join(dir, ".credentials.json"), login["auth"])
			p0ProxyBindingWrite(t, filepath.Join(dir, ".claude.json"), map[string]any{"oauthAccount": login["profile"]})
		}
	}
	p0ProxyBindingWrite(t, path, kept)
	provider.ForgetAccounts()
	raw := p0ProxyDTOReadRaw(t, "claude")
	var public providerJSON
	_ = json.Unmarshal(raw, &public)
	if !public.Isolated || public.Account == nil || len(public.Account.Logins) != 1 {
		t.Fatal("real GET must show isolated mode and exactly one Magpie login")
	}
	login := public.Account.Logins[0]
	if login.Active || login.Lapsed != "" || login.User != "p0-claude-b@example.invalid" {
		t.Fatal("isolated Magpie login must be real, non-lapsed and not CLI-active")
	}
	if _, err := p0ProxyIsolatedCandidate(raw, login.User); err != nil {
		t.Fatalf("actual isolated GET did not satisfy unchanged D plus E: %v", err)
	}
	return p0ProxyBindingStored(t, "claude"), raw, login.User
}

type p0ProxyIsolatedFile struct {
	exists bool
	data   []byte
	mode   os.FileMode
	mtime  time.Time
}

func p0ProxyIsolatedReadFile(t *testing.T, path string) p0ProxyIsolatedFile {
	t.Helper()
	info, err := os.Stat(path)
	if os.IsNotExist(err) {
		return p0ProxyIsolatedFile{}
	}
	if err != nil || !info.Mode().IsRegular() {
		t.Fatal("fixture file stat failed or is not regular")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return p0ProxyIsolatedFile{true, data, info.Mode(), info.ModTime()}
}

func p0ProxyIsolatedFiles(t *testing.T, mode string) []string {
	t.Helper()
	paths := []string{filepath.Join(os.Getenv("CLAUDE_CONFIG_DIR"), "settings.json"), filepath.Join(filepath.Dir(provider.Path()), "claude-proxy-env.json")}
	for _, path := range paths {
		resolved, err := filepath.Abs(path)
		if err != nil || resolved != path || !strings.HasPrefix(resolved, os.Getenv("HOME")+string(os.PathSeparator)) {
			t.Fatal("refuse client fixture operation outside this test's temporary HOME")
		}
		// The exact absolute targets above are verified sandbox paths. Remove
		// only setup's synthetic files, never a user profile or directory.
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			t.Fatal(err)
		}
	}
	if mode == "missing" {
		return paths
	}
	old := "http://127.0.0.1:19488"
	p0ProxyBindingWrite(t, paths[0], map[string]any{"env": map[string]string{"HTTPS_PROXY": old, "HTTP_PROXY": old, "KEEP_P0_E": "unchanged"}, "p0Unrelated": true})
	p0ProxyBindingWrite(t, paths[1], map[string]string{"HTTPS_PROXY": old, "HTTP_PROXY": old})
	if mode == "invalid" {
		if err := os.WriteFile(paths[0], []byte("{p0-e-invalid-json\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	// An old timestamp makes replacement writes observable even on a coarse
	// filesystem; compare the actual observed value, not requested precision.
	stamp := time.Unix(1700000000, 0)
	for _, path := range paths {
		if err := os.Chtimes(path, stamp, stamp); err != nil {
			t.Fatal(err)
		}
	}
	return paths
}

func p0ProxyIsolatedAssertFile(t *testing.T, path string, before p0ProxyIsolatedFile) {
	t.Helper()
	after := p0ProxyIsolatedReadFile(t, path)
	if before.exists != after.exists || !bytes.Equal(before.data, after.data) || before.mode != after.mode || !before.mtime.Equal(after.mtime) {
		t.Error("synthetic client file existence/bytes/mode/mtime changed")
	}
}

func p0ProxyIsolatedIdentityFiles() []string {
	return []string{filepath.Join(os.Getenv("CLAUDE_CONFIG_DIR"), ".credentials.json"), filepath.Join(os.Getenv("CLAUDE_CONFIG_DIR"), ".claude.json"), filepath.Join(os.Getenv("HOME"), ".claude.json")}
}

func TestP0ProxyIsolatedPreservesClientFiles(t *testing.T) {
	for _, mode := range []string{"owned", "missing", "invalid"} {
		t.Run(mode, func(t *testing.T) {
			before, raw, target := p0ProxyIsolatedSeed(t, mode != "missing")
			if mode == "missing" {
				// Combine absent client files with a genuine first proxy binding,
				// not a user instruction to pre-create a map or change modes.
				before.AccountProxies = nil
				if err := provider.Save(before); err != nil {
					t.Fatal(err)
				}
				before = p0ProxyBindingStored(t, "claude")
				raw = p0ProxyDTOReadRaw(t, "claude")
				var fields map[string]json.RawMessage
				_ = json.Unmarshal(raw, &fields)
				if _, present := fields["accountProxies"]; present || len(before.AccountProxies) != 0 {
					t.Fatal("first-binding GET must actually omit empty proxy map")
				}
			}
			paths := p0ProxyIsolatedFiles(t, mode)
			paths = append(paths, p0ProxyIsolatedIdentityFiles()...)
			files := make([]p0ProxyIsolatedFile, len(paths))
			for i, path := range paths {
				files[i] = p0ProxyIsolatedReadFile(t, path)
			}
			ops := &p0ProxyGuardIO{t: t, id: "claude"}
			if state := p0ProxyIsolatedAttempt(ops, raw, target); state != "config-observed/health-unverified" || ops.saves != 1 {
				t.Fatalf("isolated write: %s/%d", state, ops.saves)
			}
			if before.AccountProxies == nil {
				before.AccountProxies = map[string]string{}
			}
			before.AccountProxies[target] = "http://127.0.0.1:19401"
			p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "claude"))
			for i, path := range paths {
				p0ProxyIsolatedAssertFile(t, path, files[i])
			}
		})
	}
}

func TestP0ProxyIsolatedRejectsNonTruePublicMode(t *testing.T) {
	for _, mode := range []string{"false", "missing", "null", "retyped"} {
		t.Run(mode, func(t *testing.T) {
			before, raw, target := p0ProxyIsolatedSeed(t, false)
			var fields map[string]json.RawMessage
			_ = json.Unmarshal(raw, &fields)
			switch mode {
			case "false":
				fields["isolated"] = json.RawMessage("false")
			case "missing":
				delete(fields, "isolated")
			case "null":
				fields["isolated"] = json.RawMessage("null")
			case "retyped":
				fields["isolated"] = json.RawMessage(`"true"`)
			}
			// Pure DTO unit mutations, NOT actual formal GET observations.
			ops := &p0ProxyGuardIO{t: t, id: "claude"}
			if state := p0ProxyIsolatedAttempt(ops, p0ProxyBindingJSON(t, fields), target); state != "rejected" || ops.saves != 0 {
				t.Fatalf("non-true public mode: %s/%d", state, ops.saves)
			}
			p0ProxyBindingEqual(t, before, p0ProxyBindingStored(t, "claude"))
		})
	}
}

func TestP0ProxyIsolatedModeFlipIsStillNonCAS(t *testing.T) {
	before, raw, target := p0ProxyIsolatedSeed(t, false)
	identityPaths := p0ProxyIsolatedIdentityFiles()
	identityBefore := make([]p0ProxyIsolatedFile, len(identityPaths))
	for i, path := range identityPaths {
		identityBefore[i] = p0ProxyIsolatedReadFile(t, path)
	}
	paths := p0ProxyIsolatedFiles(t, "owned")
	files := []p0ProxyIsolatedFile{p0ProxyIsolatedReadFile(t, paths[0]), p0ProxyIsolatedReadFile(t, paths[1])}
	ops := &p0ProxyGuardIO{t: t, id: "claude"}
	externalWrites := 0
	ops.beforeSave = func() {
		// Runs AFTER the actual fresh GET. Lower-level Save is an external
		// synthetic mode flip, not a claimed public mode-toggle capability.
		changed := p0ProxyBindingStored(t, "claude")
		changed.Isolated = false
		externalWrites++
		if err := provider.Save(changed); err != nil {
			t.Fatal(err)
		}
		if p0ProxyBindingStored(t, "claude").Isolated {
			t.Fatal("external mode flip did not persist")
		}
		// Lower Save does not stand for a complete public mode transition.
		// Refresh fixture discovery explicitly, using REAL GET output only.
		provider.ForgetAccounts()
		var flipped providerJSON
		_ = json.Unmarshal(p0ProxyDTOReadRaw(t, "claude"), &flipped)
		foundActive := false
		for _, login := range flipped.Account.Logins {
			if login.Active && login.User == "p0-claude-a@example.invalid" {
				foundActive = true
			}
		}
		if !foundActive {
			t.Fatal("external false fixture did not rediscover actual CLI A")
		}
		// Lower Save also syncs. Re-arm the same owned synthetic baseline
		// to distinguish the NEXT formal handler's side effect from that
		// external operation. This is fixture instrumentation, not rollback.
		p0ProxyIsolatedFiles(t, "owned")
		for i, path := range paths {
			p0ProxyIsolatedAssertFile(t, path, files[i])
		}
	}
	if state := p0ProxyIsolatedAttempt(ops, raw, target); state != "unknown" || ops.saves != 1 || externalWrites != 1 {
		t.Fatalf("mode race: %s/%d external=%d", state, ops.saves, externalWrites)
	}
	after := p0ProxyBindingStored(t, "claude")
	before.Isolated = false
	before.AccountProxies[target] = "http://127.0.0.1:19401"
	p0ProxyBindingEqual(t, before, after)
	var public providerJSON
	_ = json.Unmarshal(p0ProxyDTOReadRaw(t, "claude"), &public)
	active := ""
	for _, login := range public.Account.Logins {
		if login.Active {
			active = login.User
		}
	}
	if active != "p0-claude-a@example.invalid" || active == target {
		t.Fatal("race must use actual synthetic CLI A, distinct from target B")
	}
	var settings struct {
		Env       map[string]string `json:"env"`
		Unrelated bool              `json:"p0Unrelated"`
	}
	var record map[string]string
	settingsAfter, recordAfter := p0ProxyIsolatedReadFile(t, paths[0]), p0ProxyIsolatedReadFile(t, paths[1])
	if json.Unmarshal(settingsAfter.data, &settings) != nil || json.Unmarshal(recordAfter.data, &record) != nil || bytes.Equal(settingsAfter.data, files[0].data) || bytes.Equal(recordAfter.data, files[1].data) {
		t.Fatal("formal handler did not demonstrate real client-file synchronization")
	}
	if settings.Env["HTTPS_PROXY"] != after.AccountProxies[active] || settings.Env["HTTP_PROXY"] != after.AccountProxies[active] || record["HTTPS_PROXY"] != after.AccountProxies[active] || settings.Env["KEEP_P0_E"] != "unchanged" || !settings.Unrelated {
		t.Fatal("race did not sync actual active CLI account's proxy while preserving unrelated values")
	}
	for i, path := range identityPaths {
		p0ProxyIsolatedAssertFile(t, path, identityBefore[i])
	}
	t.Log("NON-CAS: true review/fresh GET did not prevent external false; formal save synced CLI A (not target B), result unknown; no retry/rollback")
}
