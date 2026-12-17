//go:build darwin && cgo && !nogui

package gui

// THROWAWAY overlay. Actual stock Handler/assets/parent/SDK and Bun; synthetic
// profile, options and fake core only. Child init runs AppKit on the main thread.
import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/yetone/magpie/internal/plugin"
	"github.com/yetone/magpie/internal/settings"
	"github.com/yetone/magpie/internal/testenv"
)

func TestP0NativeBootstrap(t *testing.T) {
	repo := os.Getenv("P0_REPO")
	if !filepath.IsAbs(repo) || filepath.Base(repo) != "magpie-proxy-subscription" {
		t.Fatal("P0_REPO must identify this owned probe repository")
	}
	bun := testenv.Bun(t)
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("CODEX_HOME", filepath.Join(home, ".codex"))
	t.Setenv("CLAUDE_CONFIG_DIR", filepath.Join(home, ".claude"))
	t.Setenv("MAGPIE_NO_KEYCHAIN", "1")
	t.Setenv("MAGPIE_BUN", bun)
	out, err := runAppKit(t, 90*time.Second, []string{"P0_NATIVE_CHILD=1"})
	t.Logf("Native child output:\n%s", out)
	if err != nil || !strings.Contains(string(out), "P0_NATIVE_PASS") {
		t.Fatalf("native bootstrap: %v", err)
	}
}

type p0NativeState struct {
	Running bool `json:"running"`
	Starts  int  `json:"starts"`
}

type p0NativeEvent struct {
	Phase              string          `json:"phase"`
	Origin             string          `json:"origin"`
	Source             bool            `json:"source"`
	NativeServiceEmpty bool            `json:"nativeServiceEmpty"`
	Status             p0NativeState   `json:"status"`
	Checks             map[string]bool `json:"checks"`
	Error              string          `json:"error"`
}

type p0NativeResult struct {
	Phase    string `json:"phase"`
	Error    string `json:"error"`
	Evidence struct {
		ParentProtocol string          `json:"parentProtocol"`
		Bootstrap      bool            `json:"bootstrap"`
		Events         []p0NativeEvent `json:"events"`
	} `json:"evidence"`
}

func init() {
	if os.Getenv("P0_NATIVE_CHILD") != "1" {
		return
	}
	// The parent supplied isolated HOME/CF/agent variables before child init.
	// Do not invoke gui.Run: it would start a real backend/integration paths.
	testenv.ClearProxy()
	testenv.Offline()
	repo := os.Getenv("P0_REPO")
	fail := func(err error) { fmt.Println("P0_NATIVE_FAIL:", err); os.Exit(2) }
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		fail(err)
	}
	port := l.Addr().(*net.TCPAddr).Port
	if err := l.Close(); err != nil {
		fail(err)
	}
	audit := filepath.Join(os.Getenv("HOME"), "native-audit.jsonl")
	spec := filepath.Join(repo, "spikes/p0/native-bootstrap/fixture")
	config, _ := json.Marshal(map[string]any{"plugins": []any{map[string]any{
		"spec":    spec,
		"options": map[string]any{"port": port, "audit": audit},
	}}})
	if err := os.MkdirAll(settings.Dir(), 0o700); err != nil {
		fail(err)
	}
	if err := os.WriteFile(filepath.Join(settings.Dir(), "plugins.json"), config, 0o600); err != nil {
		fail(err)
	}
	driver, err := os.ReadFile(filepath.Join(repo, "spikes/p0/native-bootstrap/driver.js"))
	if err != nil {
		fail(err)
	}
	plugin.ServePages(true)
	done := make(chan p0NativeResult, 1)
	var reads, writes atomic.Int32
	h := &host{ready: make(chan struct{})}
	stock := Handler(h, nil)
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/_p0/report" && r.Method == "POST" {
			var v p0NativeResult
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 65536)).Decode(&v); err != nil {
				http.Error(w, "bad report", 400)
				return
			}
			if v.Phase != "driver-error" {
				select {
				case done <- v:
				default:
				}
			}
			w.WriteHeader(204)
			return
		}
		if r.URL.Path == "/api/plugin-pages/options" {
			b, _ := io.ReadAll(r.Body)
			r.Body = io.NopCloser(bytes.NewReader(b))
			var in struct{ Options json.RawMessage }
			_ = json.Unmarshal(b, &in)
			if len(in.Options) == 0 {
				reads.Add(1)
			} else {
				writes.Add(1)
			}
		}
		if r.URL.Path == "/" {
			rec := httptest.NewRecorder()
			stock.ServeHTTP(rec, r)
			for k, vs := range rec.Header() {
				for _, v := range vs {
					w.Header().Add(k, v)
				}
			}
			w.Header().Del("Content-Length")
			w.WriteHeader(rec.Code)
			_, _ = w.Write(rec.Body.Bytes())
			_, _ = fmt.Fprintf(w, "<script>%s</script>", driver)
			return
		}
		stock.ServeHTTP(w, r)
	})
	h.app = application.New(application.Options{
		Name:   fmt.Sprintf("magpie p0 native bootstrap %d", os.Getpid()),
		Mac:    application.MacOptions{ActivationPolicy: application.ActivationPolicyProhibited},
		Assets: application.AssetOptions{Handler: ownWindow(handler)},
	})
	h.app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
		h.main = h.app.Window.NewWithOptions(application.WebviewWindowOptions{
			Name: "p0-owned-native", Title: "P0 native isolation probe", Width: 900, Height: 700, URL: "/", Hidden: true,
		})
	})
	var exitCode atomic.Int32
	exitCode.Store(2)
	go func() {
		defer h.app.Quit()
		defer func() {
			plugin.EndHosts()
			conn, err := net.DialTimeout("tcp4", fmt.Sprintf("127.0.0.1:%d", port), time.Second)
			uiClosed := err != nil
			if conn != nil {
				_ = conn.Close()
			}
			hostRunning := plugin.Running()
			fmt.Printf("P0_NATIVE_CLEANUP: hostRunning=%v uiClosed=%v\n", hostRunning, uiClosed)
			if hostRunning || !uiClosed {
				exitCode.Store(2)
			}
		}()
		defer plugin.Settle()
		var v p0NativeResult
		select {
		case v = <-done:
		case <-time.After(65 * time.Second):
			fmt.Println("P0_NATIVE_FAIL: native report timeout")
			return
		}
		b, _ := json.Marshal(v)
		fmt.Println("P0_NATIVE_RESULT:", string(b))
		auditBytes, err := os.ReadFile(audit)
		if err != nil {
			fmt.Println("P0_NATIVE_FAIL: audit unavailable", err)
			return
		}
		fmt.Println("P0_NATIVE_AUDIT:\n" + string(auditBytes))
		fmt.Printf("P0_NATIVE_OPTIONS: reads=%d writes=%d\n", reads.Load(), writes.Load())
		if err := p0CheckNative(v, auditBytes, reads.Load(), writes.Load()); err != nil {
			fmt.Println("P0_NATIVE_FAIL:", err)
			return
		}
		fmt.Println("P0_NATIVE_PASS")
		exitCode.Store(0)
	}()
	if err := h.app.Run(); err != nil {
		fmt.Println("P0_NATIVE_FAIL:", err)
		exitCode.Store(2)
	}
	os.Exit(int(exitCode.Load()))
}

func p0CheckNative(v p0NativeResult, audit []byte, reads, writes int32) error {
	if v.Phase != "finished" || v.Evidence.ParentProtocol != "wails:" || !v.Evidence.Bootstrap || reads < 3 || writes != 1 {
		return fmt.Errorf("not finished via native reconnect and fresh options read: phase=%s error=%s reads=%d writes=%d",
			v.Phase, v.Error, reads, writes)
	}
	seen := map[string]bool{}
	readyCount := 0
	for _, e := range v.Evidence.Events {
		if !e.Source || e.Origin != "null" || e.Phase == "error" {
			return fmt.Errorf("invalid native source/origin/event")
		}
		seen[e.Phase] = true
		switch e.Phase {
		case "ready":
			readyCount++
			expectedStarts := 0
			if readyCount == 2 {
				expectedStarts = 1
			}
			if e.Status.Running || e.Status.Starts != expectedStarts || len(e.Checks) != 3 {
				return fmt.Errorf("opening started core or missing UI checks")
			}
			for _, ok := range e.Checks {
				if !ok {
					return fmt.Errorf("UI check failed")
				}
			}
		case "start":
			if !e.Status.Running || e.Status.Starts != 1 {
				return fmt.Errorf("explicit fake start failed")
			}
		case "stop":
			if e.Status.Running || e.Status.Starts != 1 {
				return fmt.Errorf("explicit fake stop failed")
			}
		}
	}
	for _, phase := range []string{"bootstrap", "ready", "start", "stop"} {
		if !seen[phase] {
			return fmt.Errorf("missing phase %s", phase)
		}
	}
	if readyCount < 2 {
		return fmt.Errorf("native reconnect did not return through the actual page bridge")
	}
	witness := map[string]bool{}
	canaryCount, moduleCount := 0, 0
	for _, line := range bytes.Split(bytes.TrimSpace(audit), []byte("\n")) {
		var a struct {
			Event, Path, Method      string
			Origin                   *string
			Code                     int
			AuthorizationPresent     bool
			Starts                   int
			Running                  bool
			FrontendAndOptionsAbsent bool
		}
		if err := json.Unmarshal(line, &a); err != nil {
			return err
		}
		if a.Event == "html" && (a.Running || a.Starts > 1) {
			return fmt.Errorf("HTML root/framing GET started the core")
		}
		if a.Event == "canary" && a.FrontendAndOptionsAbsent {
			witness["canary"] = true
			canaryCount++
		}
		if a.Event == "module" {
			moduleCount++
		}
		if a.Event == "request" && a.Method != "OPTIONS" {
			if a.Origin == nil || *a.Origin != "null" {
				return fmt.Errorf("actual HTTP request Origin was not opaque")
			}
			if a.Path == "/status" && a.Code == 401 && !a.AuthorizationPresent {
				witness["missing"] = true
			}
			if a.Path == "/status" && a.Code == 401 && a.AuthorizationPresent {
				witness["wrong"] = true
			}
			if a.Path == "/status" && a.Code == 200 && a.Starts == 0 && !a.Running {
				witness["status"] = true
			}
			if a.Path == "/runtime/start" && a.Code == 200 && a.Starts == 1 && a.Running {
				witness["start"] = true
			}
			if a.Path == "/runtime/stop" && a.Code == 200 && a.Starts == 1 && !a.Running {
				witness["stop"] = true
			}
		}
	}
	if len(witness) != 6 || canaryCount < 1 || moduleCount < 2 {
		return fmt.Errorf("missing independent backend authorization/lifecycle witnesses: %v", witness)
	}
	return nil
}
