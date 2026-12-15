//go:build darwin

package plugin

// THROWAWAY P0-F overlay; actual fixed binary, no changes to stock mechanisms.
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
	"syscall"
	"testing"
	"time"

	"github.com/yetone/magpie/internal/settings"
)

type p0RealFixture struct {
	root, target, token, url string
	opts                     map[string]any
}

func p0RealPort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	p := l.Addr().(*net.TCPAddr).Port
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}
	return p
}

func p0RealLoad(t *testing.T) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	ls, err := Plugins(ctx)
	if err != nil || len(ls) != 1 || ls[0].Error != "" {
		t.Fatalf("stock Plugins: %+v %v", ls, err)
	}
	if err := Warm(ctx); err != nil {
		t.Fatal(err)
	}
}

func p0RealSetup(t *testing.T) *p0RealFixture {
	t.Helper()
	sandbox(t)
	t.Setenv("MAGPIE_NO_KEYCHAIN", "1")
	ServePages(true)
	t.Cleanup(func() { ServePages(true) })
	repo := os.Getenv("P0_REPO")
	if !filepath.IsAbs(repo) || filepath.Base(repo) != "magpie-proxy-subscription" {
		t.Fatal("owned workspace required")
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(root, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(Settle) // End stock trees before owned temp root is removed.
	f := &p0RealFixture{root: root, target: filepath.Join(repo, "spikes/p0/real-core/fixture")}
	f.token = base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{71}, 32))
	port := p0RealPort(t)
	controller := p0RealPort(t)
	for controller == port {
		controller = p0RealPort(t)
	}
	f.url = fmt.Sprintf("http://127.0.0.1:%d", port)
	f.opts = map[string]any{"port": port, "controllerPort": controller, "privateRoot": root, "controlToken": f.token, "generation": 0}
	b, err := json.Marshal(map[string]any{"plugins": []any{map[string]any{"spec": f.target, "options": f.opts}}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(settings.Dir(), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(settings.Dir(), "plugins.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
	p0RealLoad(t)
	return f
}

func (f *p0RealFixture) ask(t *testing.T, path, body string) map[string]any {
	t.Helper()
	method := "GET"
	if body != "" {
		method = "POST"
	}
	r, err := http.NewRequest(method, f.url+path, bytes.NewBufferString(body))
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Authorization", "Bearer "+f.token)
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	client := &http.Client{Timeout: 15 * time.Second}
	response, err := client.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, 8192))
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != 200 {
		// Internal fixture status gives a bounded code, never config/secret/body.
		statusRequest, _ := http.NewRequest("GET", f.url+"/status", nil)
		statusRequest.Header.Set("Authorization", "Bearer "+f.token)
		if statusResponse, statusError := client.Do(statusRequest); statusError == nil {
			defer statusResponse.Body.Close()
			var status map[string]any
			if json.NewDecoder(io.LimitReader(statusResponse.Body, 8192)).Decode(&status) == nil {
				t.Logf("owned fixture diagnostic: %v", status)
			}
		}
		t.Fatalf("fixed operation status=%d: %v", response.StatusCode, out)
	}
	return out
}

func p0RealCurrent(t *testing.T) *host {
	t.Helper()
	hostMu.Lock()
	h := current
	hostMu.Unlock()
	if h == nil {
		t.Fatal("no stock host")
	}
	return h
}

func p0RealGone(t *testing.T, pid int) {
	t.Helper()
	until := time.Now().Add(12 * time.Second)
	for living(pid) {
		if time.Now().After(until) {
			t.Fatal("own real core outlived stock host")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func p0RealStart(t *testing.T, f *p0RealFixture) int {
	t.Helper()
	s := f.ask(t, "/runtime/start", `{"confirm":true}`)
	if s["running"] != true || s["starts"] != float64(1) || s["controllerVersion"] != "v1.19.35" ||
		s["generalConfigurationObserved"] != true ||
		s["parentDescriptorClosed"] != true || s["descriptorVisibleBeforeClose"] != true || s["parentMatchingDescriptors"] != float64(0) ||
		s["forbiddenInitialization"] != false || s["deadlineExpired"] != false {
		t.Fatalf("real ready/oracle failed: %v", s)
	}
	return int(s["corePid"].(float64))
}

func p0RealFlock(t *testing.T, file *os.File, busy bool) {
	t.Helper()
	err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
	if busy {
		if err != syscall.EWOULDBLOCK {
			t.Fatalf("REAL_FD_RETENTION_NEGATIVE: real core alive/version-ready, parent same-inode fds=0, independent contender flock=%v", err)
		}
	} else if err != nil {
		t.Fatalf("own stopped real core lock not free: %v", err)
	}
}

func p0RealSame(t *testing.T, f *p0RealFixture, file *os.File) {
	t.Helper()
	a, err := file.Stat()
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.Lstat(filepath.Join(f.root, "core.kernel-lease"))
	if err != nil || !os.SameFile(a, b) {
		t.Fatal("persistent inode changed")
	}
}

func TestP0RealCoreLifecycle(t *testing.T) {
	for _, how := range []string{"options", "EndHosts"} {
		if !t.Run(how, func(t *testing.T) {
			f := p0RealSetup(t)
			s := f.ask(t, "/status", "")
			if s["running"] != false || s["starts"] != float64(0) {
				t.Fatal("load/status autonomously starts real core")
			}
			if _, err := os.Lstat(filepath.Join(f.root, "core.kernel-lease")); !os.IsNotExist(err) {
				t.Fatal("load/status acquired descriptor")
			}
			pid := p0RealStart(t, f)
			contender, err := os.OpenFile(filepath.Join(f.root, "core.kernel-lease"), os.O_RDWR, 0)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { contender.Close() })
			p0RealFlock(t, contender, true)
			t.Log("REAL_RETENTION_PASS: fixed /version + /configs general readback + child alive + parent same-inode fds=0 + independent Go EWOULDBLOCK")
			old := p0RealCurrent(t)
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
				t.Fatal("stock host alive")
			}
			p0RealGone(t, pid)
			p0RealSame(t, f, contender)
			t.Logf("stock old-host wait=%v; own real core exited", old.wait())
			if how == "options" {
				p0RealLoad(t)
				if p0RealCurrent(t) == old {
					t.Fatal("SetOptions did not replace host")
				}
				s = f.ask(t, "/status", "")
				if s["running"] != false || s["starts"] != float64(0) {
					t.Fatal("new host auto-started")
				}
				pid = p0RealStart(t, f)
				p0RealSame(t, f, contender)
				p0RealFlock(t, contender, true)
				f.ask(t, "/runtime/stop", `{"confirm":true}`)
				p0RealGone(t, pid)
				p0RealSame(t, f, contender)
				p0RealFlock(t, contender, false)
				t.Log("REAL_OPTIONS_PASS: replacement stays stopped; explicit same-inode start; owned-child stop unlocks")
			} else {
				p0RealFlock(t, contender, false)
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				if err := Warm(ctx); err == nil {
					t.Fatal("EndHosts allowed restart")
				}
				t.Log("REAL_ENDHOSTS_PASS: own same inode free; Warm refuses; no new-Magpie-process recovery claim")
			}
		}) {
			return
		} // Retain first real safety/retention negative; no campaign.
	}
}
