//go:build darwin

package plugin

// THROWAWAY Darwin/Bun-only candidate. No changes to original mkdir cases.
import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/yetone/magpie/internal/settings"
)

func p0KernelSetup(t *testing.T) *p0LeaseFixture {
	t.Helper()
	sandbox(t)
	t.Setenv("MAGPIE_NO_KEYCHAIN", "1")
	ServePages(true)
	t.Cleanup(func() { ServePages(true) })
	repo := os.Getenv("P0_REPO")
	if !filepath.IsAbs(repo) || filepath.Base(repo) != "magpie-proxy-subscription" {
		t.Fatal("P0_REPO must identify owned workspace")
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(root, 0o700); err != nil {
		t.Fatal(err)
	}
	f := &p0LeaseFixture{root: root, target: filepath.Join(repo, "spikes/p0/host-lease/kernel-fixture"), port: p0LeasePort(t)}
	f.token = base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{53}, 32))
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

func p0KernelFile(t *testing.T, f *p0LeaseFixture) *os.File {
	t.Helper()
	file, err := os.OpenFile(filepath.Join(f.root, "core.kernel-lease"), os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { file.Close() })
	return file
}

func p0KernelSameInode(t *testing.T, file *os.File, f *p0LeaseFixture) {
	t.Helper()
	opened, err := file.Stat()
	if err != nil {
		t.Fatal(err)
	}
	path, err := os.Lstat(filepath.Join(f.root, "core.kernel-lease"))
	if err != nil || !os.SameFile(opened, path) {
		t.Fatalf("persistent lock inode changed: %v", err)
	}
}

func p0KernelFlock(t *testing.T, file *os.File, wantBusy bool) {
	t.Helper()
	err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
	if wantBusy {
		if err != syscall.EWOULDBLOCK {
			t.Fatalf("own live fake core should exclude Go contender: %v", err)
		}
	} else if err != nil {
		t.Fatalf("own stopped fake core should release same-inode flock: %v", err)
	}
}

func p0KernelStarted(t *testing.T, f *p0LeaseFixture) int {
	t.Helper()
	s := f.ask(t, "/runtime/start", `{"confirm":true}`, 200)
	if s["running"] != true || s["starts"] != float64(1) || s["parentDescriptorClosed"] != true || s["coreFdVerified"] != true {
		t.Fatalf("fake core did not verify inherited fd4 after parent close: %v", s)
	}
	return int(s["corePid"].(float64))
}

func TestP0HostKernelFdCandidate(t *testing.T) {
	for _, how := range []string{"options", "EndHosts"} {
		t.Run(how, func(t *testing.T) {
			f := p0KernelSetup(t)
			s := f.ask(t, "/status", "", 200)
			if s["running"] != false || s["starts"] != float64(0) {
				t.Fatalf("module load autostarted fake core: %v", s)
			}
			p0LeaseBadOrigin(t, f)
			if _, err := os.Lstat(filepath.Join(f.root, "core.kernel-lease")); !os.IsNotExist(err) {
				t.Fatalf("module load acquired descriptor: %v", err)
			}
			pid := p0KernelStarted(t, f)
			contender := p0KernelFile(t, f)
			p0KernelFlock(t, contender, true) // Parent already closed its fd.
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
				t.Fatal("stock host still alive")
			}
			p0LeaseCoreGone(t, pid)
			p0KernelSameInode(t, contender, f)
			t.Logf("stock old host wait=%v; fd4 verified, parent fd closed, own core truly exited", old.wait())
			if how == "options" {
				p0LeaseLoad(t)
				if p0LeaseHost(t) == old {
					t.Fatal("stock SetOptions did not replace host")
				}
				s = f.ask(t, "/status", "", 200)
				if s["running"] != false || s["starts"] != float64(0) {
					t.Fatalf("replacement autostarted fake core: %v", s)
				}
				pid = p0KernelStarted(t, f) // Reacquire persistent inode explicitly.
				p0KernelSameInode(t, contender, f)
				p0KernelFlock(t, contender, true)
				f.ask(t, "/runtime/stop", `{"confirm":true}`, 200)
				p0LeaseCoreGone(t, pid)
				p0KernelSameInode(t, contender, f)
				p0KernelFlock(t, contender, false)
				f.events(t, 2, 2, 1)
			} else {
				p0KernelFlock(t, contender, false) // Own inode only, not host restart.
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				if err := Warm(ctx); err == nil {
					t.Fatal("EndHosts allowed another host")
				}
				f.events(t, 1, 1, 0)
			}
			// Contender cleanup closes its own fd; never LOCK_UN/unlink.
			t.Logf("KERNEL CANDIDATE %s: same inode preserved, no stale kernel lock after own core exit; Bun fake only", how)
		})
	}
}
