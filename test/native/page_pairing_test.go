//go:build darwin && cgo && !nogui

package gui

// Overlay-only test. No stock source, application bundle, SDK or transport
// policy is changed. Two appended DOM drivers operate a temporary product copy.
import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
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

func TestMPSNativePairing(t *testing.T) {
	repo := os.Getenv("MPS_REPO")
	if !filepath.IsAbs(repo) || filepath.Base(repo) != "magpie-proxy-subscription" {
		t.Fatal("MPS_REPO must identify the experiment repository")
	}
	t.Setenv("MAGPIE_BUN", testenv.Bun(t))
	out, err := runAppKit(t, 100*time.Second, []string{"MPS_NATIVE_CHILD=1"})
	t.Logf("Native product pairing output:\n%s", out)
	if err != nil || !strings.Contains(string(out), "MPS_NATIVE_PASS") {
		t.Fatalf("native product pairing failed: %v", err)
	}
}

func init() {
	if os.Getenv("MPS_NATIVE_CHILD") != "1" {
		return
	}
	testenv.Offline()
	for _, name := range []string{"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"} {
		_ = os.Setenv(name, "http://127.0.0.1:9")
	}
	_ = os.Setenv("NO_PROXY", "127.0.0.1,localhost,::1")
	fail := func(err error) { fmt.Println("MPS_NATIVE_FAIL:", err); os.Exit(2) }
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		fail(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	if err := listener.Close(); err != nil {
		fail(err)
	}
	repo, spec := os.Getenv("MPS_REPO"), os.Getenv("MPS_NATIVE_FIXTURE")
	options := map[string]any{"port": port, "experimentalPageService": true}
	config, _ := json.Marshal(map[string]any{"plugins": []any{map[string]any{"spec": spec, "options": options}}})
	if err := os.MkdirAll(settings.Dir(), 0o700); err != nil {
		fail(err)
	}
	configFile := filepath.Join(settings.Dir(), "plugins.json")
	if err := os.WriteFile(configFile, config, 0o600); err != nil {
		fail(err)
	}
	if err := os.WriteFile(filepath.Join(settings.Dir(), "settings.json"),
		[]byte(`{"proxy":"http://127.0.0.1:9","pluginProxy":"http://127.0.0.1:9","noAutoUpdate":true,"noAutoDownload":true}`), 0o600); err != nil {
		fail(err)
	}
	driver, err := os.ReadFile(filepath.Join(repo, "test/native/parent-driver.js"))
	if err != nil {
		fail(err)
	}
	plugin.ServePages(true)
	done := make(chan map[string]any, 1)
	h := &host{ready: make(chan struct{})}
	stock := Handler(h, nil)
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/__mps_native/") {
			if r.Method != "POST" {
				http.Error(w, "method", 405)
				return
			}
			switch r.URL.Path {
			case "/__mps_native/event":
				b, _ := io.ReadAll(http.MaxBytesReader(w, r.Body, 4096))
				fmt.Println("MPS_NATIVE_EVENT:", string(b))
				w.WriteHeader(204)
			case "/__mps_native/code":
				file := filepath.Join(settings.Dir(), "magpie-proxy-subscription", fmt.Sprintf("page-service-%d.json", port))
				ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
				defer cancel()
				out, err := exec.CommandContext(ctx, os.Getenv("MAGPIE_BUN"), filepath.Join(repo, "plugin/pair.mjs"), file).Output()
				if err != nil {
					http.Error(w, "pairing failed", 503)
					return
				}
				fields := strings.Fields(string(out))
				if len(fields) == 0 || !regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`).MatchString(fields[len(fields)-1]) {
					http.Error(w, "invalid code", 503)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]string{"code": fields[len(fields)-1]})
			case "/__mps_native/restart":
				plugin.Restart()
				ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
				defer cancel()
				if err := plugin.Warm(ctx); err != nil {
					http.Error(w, "host restart failed", 503)
					return
				}
				w.WriteHeader(204)
			case "/__mps_native/report":
				var value map[string]any
				if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32768)).Decode(&value); err != nil {
					http.Error(w, "invalid report", 400)
					return
				}
				select {
				case done <- value:
				default:
				}
				w.WriteHeader(204)
			default:
				http.NotFound(w, r)
			}
			return
		}
		if r.URL.Path == "/" {
			rec := httptest.NewRecorder()
			stock.ServeHTTP(rec, r)
			for key, values := range rec.Header() {
				for _, value := range values {
					w.Header().Add(key, value)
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
		Name:   fmt.Sprintf("magpie pairing isolation %d", os.Getpid()),
		Mac:    application.MacOptions{ActivationPolicy: application.ActivationPolicyProhibited},
		Assets: application.AssetOptions{Handler: ownWindow(handler)},
	})
	h.app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
		h.main = h.app.Window.NewWithOptions(application.WebviewWindowOptions{
			Name: "mps-owned-pairing", Title: "MPS isolated pairing validation",
			Width: 1000, Height: 800, URL: "/", Hidden: true,
		})
	})
	var exitCode atomic.Int32
	exitCode.Store(2)
	go func() {
		defer h.app.Quit()
		defer func() {
			if audit, err := os.ReadFile(filepath.Join(settings.Dir(), "native-audit.jsonl")); err == nil {
				_ = os.WriteFile(filepath.Join(os.Getenv("MPS_NATIVE_WORK"), "native-audit.jsonl"), audit, 0o600)
				fmt.Println("MPS_NATIVE_HTTP:", string(audit))
			}
		}()
		defer func() {
			plugin.EndHosts()
			conn, err := net.DialTimeout("tcp4", fmt.Sprintf("127.0.0.1:%d", port), time.Second)
			if conn != nil {
				_ = conn.Close()
			}
			if err == nil || plugin.Running() {
				fmt.Println("MPS_NATIVE_FAIL: owned listener or host survived cleanup")
				exitCode.Store(2)
			}
		}()
		defer plugin.Settle()
		var value map[string]any
		select {
		case value = <-done:
		case <-time.After(75 * time.Second):
			fmt.Println("MPS_NATIVE_FAIL: native report timeout")
			return
		}
		result, _ := json.Marshal(value)
		fmt.Println("MPS_NATIVE_RESULT:", string(result))
		_ = os.WriteFile(filepath.Join(os.Getenv("MPS_NATIVE_WORK"), "result.json"), result, 0o600)
		if value["phase"] != "finished" {
			return
		}
		evidence, ok := value["evidence"].(map[string]any)
		if !ok || evidence["parentProtocol"] != "wails:" {
			fmt.Println("MPS_NATIVE_FAIL: missing native parent evidence")
			return
		}
		rows, ok := evidence["events"].([]any)
		if !ok {
			fmt.Println("MPS_NATIVE_FAIL: missing iframe events")
			return
		}
		phases := map[string]int{}
		for _, row := range rows {
			event, ok := row.(map[string]any)
			if !ok || event["origin"] != "null" || event["source"] != true {
				fmt.Println("MPS_NATIVE_FAIL: unexpected iframe identity")
				return
			}
			phase, _ := event["phase"].(string)
			phases[phase]++
		}
		if phases["paired"] != 3 || phases["disconnected"] != 1 || phases["expired"] != 1 || phases["bootstrap"] != 2 {
			fmt.Println("MPS_NATIVE_FAIL: incomplete lifecycle")
			return
		}
		saved, err := os.ReadFile(configFile)
		if err != nil || string(saved) != string(config) {
			fmt.Println("MPS_NATIVE_FAIL: options changed")
			return
		}
		if _, err := os.Stat(filepath.Join(settings.Dir(), "magpie-proxy-subscription", "default")); !os.IsNotExist(err) {
			fmt.Println("MPS_NATIVE_FAIL: profile opened")
			return
		}
		audit, err := os.ReadFile(filepath.Join(settings.Dir(), "native-audit.jsonl"))
		if err != nil {
			fmt.Println("MPS_NATIVE_FAIL: missing independent audit")
			return
		}
		_ = os.WriteFile(filepath.Join(os.Getenv("MPS_NATIVE_WORK"), "native-audit.jsonl"), audit, 0o600)
		anonymous, authenticated := 0, 0
		for _, line := range strings.Split(strings.TrimSpace(string(audit)), "\n") {
			var row struct {
				Path, Method, Origin string
				AuthorizationPresent bool
				Status               int
			}
			if err := json.Unmarshal([]byte(line), &row); err != nil {
				fmt.Println("MPS_NATIVE_FAIL: invalid audit")
				return
			}
			if row.Path == "/api/state" {
				if row.Origin != "null" {
					fmt.Println("MPS_NATIVE_FAIL: unexpected browser Origin")
					return
				}
				if row.Status == 401 {
					anonymous++
				}
				if row.Status == 200 && row.AuthorizationPresent {
					authenticated++
				}
			}
		}
		if anonymous < 3 || authenticated < 3 {
			fmt.Println("MPS_NATIVE_FAIL: missing independent authorization observations")
			return
		}
		fmt.Printf("MPS_NATIVE_AUDIT: anonymousOrStale401=%d authorized200=%d\n", anonymous, authenticated)
		fmt.Println("MPS_NATIVE_PASS")
		exitCode.Store(0)
	}()
	if err := h.app.Run(); err != nil {
		fmt.Println("MPS_NATIVE_FAIL:", err)
		exitCode.Store(2)
	}
	os.Exit(int(exitCode.Load()))
}
