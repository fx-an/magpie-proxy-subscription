package plugin

import (
	"os"
	"testing"
)

// Overlaid into the pinned Magpie checkout. No installation or plugin service.
func TestP1Manifest(t *testing.T) {
	dir := os.Getenv("P1_PLUGIN_DIR")
	window, only := Window(dir)
	if window == nil || window.Page == nil || only || window.Page.Title != "代理订阅" || len(window.Reads) != 0 {
		t.Fatal("unexpected stock page declaration or permissions")
	}
	if _, ok := FileIn(window.Page.Dir, "index.html"); !ok {
		t.Fatal("page missing from plugin directory")
	}
}
