//go:build !windows

package plugin

// THROWAWAY overlay. Real stock load/options/shutdown; only synthetic children.
import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/yetone/magpie/internal/settings"
)

type p0LeaseFixture struct {
	root, target, token, url string
	port                     int
	opts                     map[string]any
}

func p0LeaseSetup(t *testing.T) *p0LeaseFixture {
	t.Helper()
	sandbox(t) // stock TestMain supplies offline guard; sandbox supplies temp HOME.
	t.Setenv("MAGPIE_NO_KEYCHAIN", "1")
	ServePages(true)
	t.Cleanup(func() { ServePages(true) })
	repo := os.Getenv("P0_REPO")
	if !filepath.IsAbs(repo) || filepath.Base(repo) != "magpie-proxy-subscription" {
		t.Fatal("P0_REPO must identify the owned workspace repository")
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(root, 0o700); err != nil {
		t.Fatal(err)
	}
	f := &p0LeaseFixture{root: root, target: filepath.Join(repo, "spikes/p0/host-lease/fixture"), port: p0LeasePort(t)}
	f.token = base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{37}, 32))
	f.url = fmt.Sprintf("http://127.0.0.1:%d", f.port)
	f.opts = map[string]any{"port": f.port, "privateRoot": root, "controlToken": f.token, "generation": 0}
	config, err := json.Marshal(map[string]any{"plugins": []any{map[string]any{"spec": f.target, "options": f.opts}}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(settings.Dir(), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(settings.Dir(), "plugins.json"), config, 0o600); err != nil {
		t.Fatal(err)
	}
	p0LeaseLoad(t)
	return f
}

func p0LeasePort(t *testing.T) int {
	t.Helper()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	if err := listener.Close(); err != nil {
		t.Fatal(err)
	}
	return port
}

func p0LeaseLoad(t *testing.T) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	loaded, err := Plugins(ctx)
	if err != nil || len(loaded) != 1 || loaded[0].Error != "" {
		t.Fatalf("real stock Plugins: %+v, %v", loaded, err)
	}
	if err := Warm(ctx); err != nil {
		t.Fatal(err)
	}
}

func (f *p0LeaseFixture) request(path, body, token string) (int, map[string]any, error) {
	method := "GET"
	if body != "" {
		method = "POST"
	}
	r, err := http.NewRequest(method, f.url+path, strings.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	r.Header.Set("Authorization", "Bearer "+token)
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	client := &http.Client{Timeout: 8 * time.Second}
	res, err := client.Do(r)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 8192))
	if err != nil {
		return res.StatusCode, nil, err
	}
	var out map[string]any
	err = json.Unmarshal(data, &out)
	return res.StatusCode, out, err
}

func (f *p0LeaseFixture) ask(t *testing.T, path, body string, want int) map[string]any {
	t.Helper()
	code, out, err := f.request(path, body, f.token)
	if err != nil || code != want {
		t.Fatalf("%s status=%d result=%v err=%v, want %d", path, code, out, err, want)
	}
	return out
}

func p0LeaseBadOrigin(t *testing.T, f *p0LeaseFixture) {
	t.Helper()
	r, err := http.NewRequest("POST", f.url+"/runtime/start", strings.NewReader(`{"confirm":true}`))
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Authorization", "Bearer "+f.token)
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Origin", "https://untrusted.invalid")
	client := &http.Client{Timeout: 8 * time.Second}
	res, err := client.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var out map[string]any
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != 403 || out["error"] != "bad_origin" {
		t.Fatalf("fixture lost Origin policy: status=%d result=%v", res.StatusCode, out)
	}
	s := f.ask(t, "/status", "", 200)
	if s["running"] != false || s["starts"] != float64(0) {
		t.Fatalf("bad-origin request started a core: %v", s)
	}
	t.Log("valid fixture token + untrusted Origin start refused 403/bad_origin; zero core")
}

func (f *p0LeaseFixture) record(t *testing.T) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(f.root, "core.lease/owner.json"))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func (f *p0LeaseFixture) noLease(t *testing.T) {
	t.Helper()
	if _, err := os.Lstat(filepath.Join(f.root, "core.lease")); !os.IsNotExist(err) {
		t.Fatalf("expected no lease, got %v", err)
	}
}

func (f *p0LeaseFixture) events(t *testing.T, loaded, started, stopped int) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(f.root, "events.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	counts := map[string]int{}
	for _, line := range strings.Split(strings.TrimSpace(string(b)), "\n") {
		var event struct{ Action string }
		if err := json.Unmarshal([]byte(line), &event); err != nil {
			t.Fatal(err)
		}
		counts[event.Action]++
	}
	if counts["loaded"] != loaded || counts["started"] != started || counts["stopped"] != stopped {
		t.Fatalf("unexpected owned fixture event counts: %v", counts)
	}
	t.Logf("owned fixture events: loaded=%d started=%d stopped=%d", loaded, started, stopped)
}

func p0LeaseCoreGone(t *testing.T, pid int) {
	t.Helper()
	// Oracle probes ONLY a PID returned by this fixture's live ChildProcess handle.
	// No PID-based runtime recovery, no signal/kill cleanup, no user process scans.
	until := time.Now().Add(15 * time.Second)
	for living(pid) {
		if time.Now().After(until) {
			t.Fatalf("owned fake core %d outlived stock host", pid)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func p0LeaseHost(t *testing.T) *host {
	t.Helper()
	hostMu.Lock()
	h := current
	hostMu.Unlock()
	if h == nil {
		t.Fatal("no stock host")
	}
	return h
}

func TestP0HostLeaseExplicitStopThenOptions(t *testing.T) {
	f := p0LeaseSetup(t)
	s := f.ask(t, "/status", "", 200)
	if s["running"] != false || s["starts"] != float64(0) || s["held"] != false {
		t.Fatalf("module load/status started core: %v", s)
	}
	f.noLease(t)
	f.events(t, 1, 0, 0)
	if code, _, err := f.request("/runtime/start", `{"confirm":true}`, "wrong"); err != nil || code != 401 {
		t.Fatalf("unauthenticated start: %d %v", code, err)
	}
	f.ask(t, "/runtime/start", `{"confirm":false}`, 400)
	p0LeaseBadOrigin(t, f)
	f.noLease(t)
	var wg sync.WaitGroup
	errs := make(chan error, 6)
	for range 6 {
		wg.Go(func() {
			code, result, err := f.request("/runtime/start", `{"confirm":true}`, f.token)
			if err != nil || code != 200 || result["starts"] != float64(1) {
				errs <- fmt.Errorf("concurrent start %d %v %v", code, result, err)
			}
		})
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}
	s = f.ask(t, "/status", "", 200)
	if s["running"] != true || s["held"] != true || s["starts"] != float64(1) {
		t.Fatalf("explicit starts did not own exactly one core: %v", s)
	}
	pid := int(s["corePid"].(float64))
	f.record(t)
	s = f.ask(t, "/runtime/stop", `{"confirm":true}`, 200)
	if s["running"] != false || s["held"] != false {
		t.Fatalf("explicit stop: %v", s)
	}
	p0LeaseCoreGone(t, pid)
	f.noLease(t)
	f.events(t, 1, 1, 1)
	old := p0LeaseHost(t)
	f.opts["generation"] = 1
	if err := SetOptions(f.target, f.opts); err != nil {
		t.Fatal(err)
	}
	p0LeaseLoad(t)
	if p0LeaseHost(t) == old {
		t.Fatal("SetOptions did not replace stock host")
	}
	s = f.ask(t, "/status", "", 200)
	if s["running"] != false || s["starts"] != float64(0) {
		t.Fatalf("replacement autonomously started core: %v", s)
	}
	f.noLease(t)
	s = f.ask(t, "/runtime/start", `{"confirm":true}`, 200)
	pid = int(s["corePid"].(float64))
	f.ask(t, "/runtime/stop", `{"confirm":true}`, 200)
	p0LeaseCoreGone(t, pid)
	f.noLease(t)
	f.events(t, 2, 2, 2)
	t.Log("POSITIVE stock load/status and refused starts: no lease/core; six explicit starts: one core; explicit stop releases; real SetOptions replacement permits explicit fresh start")
}

func TestP0HostLeaseRunningRetirementFailsClosed(t *testing.T) {
	for _, how := range []string{"options", "EndHosts"} {
		t.Run(how, func(t *testing.T) {
			f := p0LeaseSetup(t)
			s := f.ask(t, "/runtime/start", `{"confirm":true}`, 200)
			pid := int(s["corePid"].(float64))
			before := f.record(t)
			old := p0LeaseHost(t)
			if how == "options" {
				f.opts["generation"] = 1
				if err := SetOptions(f.target, f.opts); err != nil {
					t.Fatal(err)
				}
			} else {
				EndHosts()
			}
			select {
			case <-old.dead:
			case <-time.After(15 * time.Second):
				t.Fatal("stock host did not die")
			}
			p0LeaseCoreGone(t, pid)
			if !bytes.Equal(before, f.record(t)) {
				t.Fatal("retirement unexpectedly changed lease record")
			}
			t.Logf("old stock host wait result: %v", old.wait())
			if how == "options" {
				p0LeaseLoad(t)
				if p0LeaseHost(t) == old {
					t.Fatal("stock host not replaced")
				}
				f.ask(t, "/runtime/start", `{"confirm":true}`, 500)
				s = f.ask(t, "/status", "", 200)
				if s["lastError"] != "LEASE_HELD" || s["running"] != false || s["starts"] != float64(0) {
					t.Fatalf("new host did not fail closed without spawning: %v", s)
				}
				// A new runtime cannot release the previous host's lease via stop.
				f.ask(t, "/runtime/stop", `{"confirm":true}`, 200)
				if !bytes.Equal(before, f.record(t)) {
					t.Fatal("new host removed stale lease")
				}
				f.events(t, 2, 1, 1)
			} else {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				if err := Warm(ctx); err == nil {
					t.Fatal("EndHosts permitted another host")
				} else {
					t.Logf("after EndHosts real Warm refused: %v", err)
				}
				f.events(t, 1, 1, 0)
			}
			t.Logf("NEGATIVE %s: stock host dead; own core PID %d truly gone; nonce record unchanged; no takeover/recovery", how, pid)
		})
	}
}
