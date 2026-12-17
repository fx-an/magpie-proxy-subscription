//go:build darwin

package plugin

// Overlaid as an additional test into the fixed upstream source. Stock host,
// IPC and process-tree code remain untouched. No user profile is loaded.
import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/yetone/magpie/internal/settings"
)

type productHostFixture struct {
	root, target, url, token string
	exitPort                 int
	options                  map[string]any
}

func productHostPort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := l.Addr().(*net.TCPAddr).Port
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}
	return port
}

func productHostLoad(t *testing.T) *host {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	loaded, err := Plugins(ctx)
	if err != nil || len(loaded) != 1 || loaded[0].Error != "" {
		t.Fatalf("stock plugin load failed: %v %+v", err, loaded)
	}
	if err := Warm(ctx); err != nil {
		t.Fatal(err)
	}
	hostMu.Lock()
	h := current
	hostMu.Unlock()
	if h == nil {
		t.Fatal("stock host missing")
	}
	return h
}

func productHostConfig(t *testing.T, target string, options map[string]any) {
	t.Helper()
	if err := os.MkdirAll(settings.Dir(), 0o700); err != nil {
		t.Fatal(err)
	}
	b, err := json.Marshal(map[string]any{"plugins": []any{map[string]any{"spec": target, "options": options}}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(settings.Dir(), "plugins.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
}

func productHostSetup(t *testing.T) *productHostFixture {
	t.Helper()
	sandbox(t)
	t.Setenv("MAGPIE_NO_KEYCHAIN", "1")
	ServePages(true)
	t.Cleanup(func() { ServePages(true) })
	repo, archive := os.Getenv("PRODUCT_REPO"), os.Getenv("PRODUCT_CORE_ARCHIVE")
	if !filepath.IsAbs(repo) || !filepath.IsAbs(archive) {
		t.Fatal("explicit owned fixture paths required")
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(root, 0o700); err != nil {
		t.Fatal(err)
	}
	// Registered after TempDir, so stock processes end before files are removed.
	t.Cleanup(Settle)
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		t.Fatal(err)
	}
	port, exitPort := productHostPort(t), productHostPort(t)
	for exitPort == port {
		exitPort = productHostPort(t)
	}
	f := &productHostFixture{root: root, target: filepath.Join(repo, "test/host-fixture"),
		url: fmt.Sprintf("http://127.0.0.1:%d", port), token: base64.RawURLEncoding.EncodeToString(key), exitPort: exitPort}
	f.options = map[string]any{"root": root, "archive": archive, "port": port, "exitPort": exitPort, "token": f.token, "generation": 0}
	productHostConfig(t, f.target, f.options)
	productHostLoad(t)
	return f
}

func (f *productHostFixture) ask(t *testing.T, path string, want int) map[string]any {
	t.Helper()
	method, body := "POST", []byte(`{"confirm":true}`)
	if path == "/status" {
		method, body = "GET", nil
	}
	r, err := http.NewRequest(method, f.url+path, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Authorization", "Bearer "+f.token)
	client := &http.Client{Timeout: 25 * time.Second}
	response, err := client.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var out map[string]any
	if err := json.NewDecoder(io.LimitReader(response.Body, 8192)).Decode(&out); err != nil {
		t.Fatalf("fixture response invalid: status=%d: %v", response.StatusCode, err)
	}
	if response.StatusCode != want {
		t.Fatalf("fixture %s returned %d: %v", path, response.StatusCode, out)
	}
	return out
}

func productHostDead(t *testing.T, h *host, pid int) {
	t.Helper()
	select {
	case <-h.dead:
	case <-time.After(15 * time.Second):
		t.Fatal("owned stock host did not exit")
	}
	until := time.Now().Add(15 * time.Second)
	// Observation only, using the PID supplied by this fixture's owned handle.
	// No PID-based termination or recovery is performed.
	for living(pid) {
		if time.Now().After(until) {
			t.Fatal("owned core survived stock host cleanup")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func (f *productHostFixture) start(t *testing.T) int {
	t.Helper()
	out := f.ask(t, "/start", 200)
	status := out["status"].(map[string]any)
	if status["state"] != "running" || status["ingress"] != "forwarding" {
		t.Fatalf("unexpected product runtime state: %v", status)
	}
	return int(out["pid"].(float64))
}

func (f *productHostFixture) idle(t *testing.T) {
	t.Helper()
	out := f.ask(t, "/status", 200)
	if len(out["status"].([]any)) != 0 || out["starts"] != float64(0) {
		t.Fatal("host loading started a core or replayed an operation")
	}
}

func (f *productHostFixture) lease(t *testing.T) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(f.root, "runtime/runtime.owner/owner.json"))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func (f *productHostFixture) preserved(t *testing.T, before []byte) {
	t.Helper()
	if !bytes.Equal(f.lease(t), before) {
		t.Fatal("unconfirmed lease was altered")
	}
	l, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", f.exitPort))
	if err != nil {
		t.Fatal("stable port remained occupied after the stock host ended")
	}
	l.Close()
}

func TestProductHostEntry(t *testing.T) {
	sandbox(t)
	productHostConfig(t, filepath.Join(os.Getenv("PRODUCT_REPO"), "plugin"), nil)
	productHostLoad(t)
	t.Log("actual product server entry loaded; exported backend helpers were not invoked")
}

func TestProductHostLifecycle(t *testing.T) {
	for _, how := range []string{"explicit-close", "options", "killed-host"} {
		t.Run(how, func(t *testing.T) {
			f := productHostSetup(t)
			f.idle(t)
			if _, err := os.Lstat(filepath.Join(f.root, "runtime/runtime.owner")); !os.IsNotExist(err) {
				t.Fatal("loading acquired runtime ownership")
			}
			pid := f.start(t)
			before := f.lease(t)
			hostMu.Lock()
			old := current
			hostMu.Unlock()
			if how == "explicit-close" {
				if f.ask(t, "/close", 200)["closed"] != true {
					t.Fatal("explicit close not confirmed")
				}
				if _, err := os.Lstat(filepath.Join(f.root, "runtime/runtime.owner")); !os.IsNotExist(err) {
					t.Fatal("confirmed cleanup left its lease")
				}
			}
			if how == "killed-host" {
				if err := old.cmd.Process.Kill(); err != nil {
					t.Fatal(err)
				}
			} else {
				f.options["generation"] = 1
				if err := SetOptions(f.target, f.options); err != nil {
					t.Fatal(err)
				}
			}
			productHostDead(t, old, pid)
			if how != "explicit-close" {
				f.preserved(t, before)
			}
			if productHostLoad(t) == old {
				t.Fatal("stock host was not replaced")
			}
			f.idle(t)
			if how == "explicit-close" {
				f.start(t)
				f.ask(t, "/close", 200)
				t.Log("explicit close reaped the core and released the lease; replacement stayed idle until explicit start")
			} else {
				if f.ask(t, "/start", 409)["error"] != "RUNTIME_OWNER_UNAVAILABLE" {
					t.Fatal("replacement took over an unconfirmed lease")
				}
				f.preserved(t, before)
				t.Log("stock replacement reaped the core; unchanged lease refused a new explicit start")
			}
		})
	}
}

// Run in a separate test process: EndHosts is terminal in stock Magpie.
func TestProductHostEndHosts(t *testing.T) {
	f := productHostSetup(t)
	f.idle(t)
	pid := f.start(t)
	before := f.lease(t)
	hostMu.Lock()
	old := current
	hostMu.Unlock()
	EndHosts()
	productHostDead(t, old, pid)
	f.preserved(t, before)
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := Warm(ctx); err == nil {
		t.Fatal("stock EndHosts unexpectedly allowed another host")
	}
	t.Log("stock EndHosts reaped the core and retained the lease; Warm stayed refused")
}
