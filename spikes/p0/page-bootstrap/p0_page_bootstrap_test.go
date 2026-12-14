package gui

// THROWAWAY opt-in live-browser probe, overlaid into the fixed upstream tests.
// Uses the real Handler/assets/bridge/options/Bun host, but no native app or keys.
import (
	"encoding/json"
	"fmt"
	"net"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yetone/magpie/internal/plugin"
	"github.com/yetone/magpie/internal/settings"
	"github.com/yetone/magpie/internal/testenv"
)

func TestP0PageBootstrapLiveBrowser(t *testing.T) {
	repo := os.Getenv("P0_REPO")
	if !filepath.IsAbs(repo) || filepath.Base(repo) != "magpie-proxy-subscription" {
		t.Fatal("opt-in P0_REPO must identify the workspace probe repository")
	}
	bun := testenv.Bun(t)
	sandboxHome(t)
	t.Setenv("MAGPIE_NO_KEYCHAIN", "1")
	t.Setenv("MAGPIE_BUN", bun)
	plugin.ServePages(true)
	t.Cleanup(func() { plugin.Settle(); plugin.EndHosts(); plugin.ServePages(false) })
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	servicePort := listener.Addr().(*net.TCPAddr).Port
	if err := listener.Close(); err != nil {
		t.Fatal(err)
	}
	config := map[string]any{"plugins": []any{map[string]any{
		"spec":    filepath.Join(repo, "spikes/p0/page-bootstrap/fixture"),
		"options": map[string]any{"port": servicePort},
	}}}
	b, err := json.Marshal(config)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(settings.Dir(), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(settings.Dir(), "plugins.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
	const key = "synthetic-p0-web-sign-in-only-not-an-admin-key"
	server := httptest.NewUnstartedServer(nil)
	port := fmt.Sprint(server.Listener.Addr().(*net.TCPAddr).Port)
	server.Config.Handler = webHandler(port, key, "isolated P0 test", nil, webPageHandler(t, webHost{}, nil))
	server.Start()
	t.Cleanup(server.Close)
	done := filepath.Join(repo, "runtime", fmt.Sprintf("p0-bootstrap-done-%d.txt", time.Now().UnixNano()))
	t.Logf("P0_BROWSER_URL=%s/?k=%s", server.URL, key)
	t.Logf("P0_BROWSER_DONE=%s", done)
	t.Log("Only synthetic plugin configuration is served; no real account or gateway listener.")
	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	deadline := time.NewTimer(5 * time.Minute)
	defer deadline.Stop()
	for {
		select {
		case <-deadline.C:
			t.Fatal("browser did not finish the opt-in probe within five minutes")
		case <-ticker.C:
			result, err := os.ReadFile(done)
			if os.IsNotExist(err) {
				continue
			}
			if err != nil {
				t.Fatal(err)
			}
			if strings.TrimSpace(string(result)) != "PASS" {
				t.Fatal("browser reported failed assertions")
			}
			t.Log("Browser assertion completion received; closing isolated server and real Bun host.")
			return
		}
	}
}
