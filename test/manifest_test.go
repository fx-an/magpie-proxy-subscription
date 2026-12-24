package plugin

import (
	"os"
	"testing"
)

// Overlaid into the pinned Magpie checkout. No installation or plugin service.
func TestP1Manifest(t *testing.T) {
	for _, dir := range []string{os.Getenv("P1_PLUGIN_DIR"), os.Getenv("P1_PLUGIN_DIR") + "/.."} {
		if got := InstalledName(dir); got != "代理订阅" {
			t.Fatalf("unexpected plugin display name %q", got)
		}
		window, only := Window(dir)
		if window == nil || window.Page == nil || only || window.Page.Title != "代理订阅" || len(window.Reads) != 0 {
			t.Fatal("unexpected stock page declaration or permissions")
		}
		if _, ok := FileIn(window.Page.Dir, "index.html"); !ok {
			t.Fatal("page missing from plugin directory")
		}
	}
}
