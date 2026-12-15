package gui

// P0-H. Separate Bun processes own the critical sections. Only the isolated
// Go parent invokes the stock handlers, with fixed fixture identities.
import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

type p0Writer struct {
	t   *testing.T
	cmd *exec.Cmd
	in  io.WriteCloser
	out *bufio.Scanner
}

func p0WriterStart(t *testing.T, root string, mode ...string) *p0Writer {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	t.Cleanup(cancel)
	args := []string{filepath.Join(os.Getenv("P0_LOCK_DIR"), "worker.mjs"), root}
	cmd := exec.CommandContext(ctx, os.Getenv("P0_LOCK_BUN"), append(args, mode...)...)
	cmd.Dir = filepath.Dir(root)
	cmd.Env = []string{"HOME=" + cmd.Dir, "TMPDIR=" + cmd.Dir, "PATH=", "BUN_INSTALL_AUTO=disable"}
	cmd.Stderr = os.Stderr
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if cmd.ProcessState == nil {
			cancel()
			_ = cmd.Wait()
		}
	})
	return &p0Writer{t, cmd, in, bufio.NewScanner(out)}
}
func (w *p0Writer) expect(token string) {
	w.t.Helper()
	if !w.out.Scan() || w.out.Text() != token {
		w.t.Fatalf("expected worker phase %q, got %q (%v)", token, w.out.Text(), w.out.Err())
	}
}
func (w *p0Writer) reply(token string) {
	w.t.Helper()
	if _, err := fmt.Fprintln(w.in, token); err != nil {
		w.t.Fatal(err)
	}
}
func (w *p0Writer) finish(state string) {
	w.t.Helper()
	w.expect(state)
	_ = w.in.Close()
	if w.out.Scan() || w.out.Err() != nil {
		w.t.Fatal("unexpected action after final result")
	}
	if err := w.cmd.Wait(); err != nil {
		w.t.Fatal(err)
	}
}
func (w *p0Writer) crash() {
	w.t.Helper()
	if err := w.cmd.Process.Kill(); err != nil {
		w.t.Fatal(err)
	}
	if w.cmd.Wait() == nil || w.cmd.ProcessState.Sys().(syscall.WaitStatus).Signal() != syscall.SIGKILL {
		w.t.Fatal("worker did not terminate as expected")
	}
}

func p0WriterRoot(t *testing.T) string {
	t.Helper()
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(home, "p0-writers")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	return root
}

func p0WriteDigest(t *testing.T, raw []byte) string {
	t.Helper()
	return fmt.Sprintf("%x", sha256.Sum256(p0ProxyScopeSnapshot(t, raw)))
}
func p0WriteExpected(t *testing.T, raw []byte, form map[string]any) []byte {
	t.Helper()
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	fields["accountProxies"] = p0ProxyBindingJSON(t, form["accountProxies"])
	return p0ProxyBindingJSON(t, fields)
}

// Interleave at exact pipe barriers, never by sleeping. All requests still go
// through the fixed GET and save handlers. A contender must emit no read/save.
func TestP0ProxyWriteLock(t *testing.T) {
	for _, mode := range []string{"two-writers", "crash-before-intent", "crash-before-dispatch", "crash-after-commit", "lost-response", "readback-drift", "external-between-read-and-save"} {
		t.Run(mode, func(t *testing.T) {
			root := p0WriterRoot(t)
			want := p0CycleSeed(t, "codex")
			read := func() []byte { return p0ProxyDTOReadRaw(t, want.ID) }
			baseline := read()
			ids := p0CycleIDs(t, baseline)
			const a = "http://127.0.0.1:19801"
			const b = "http://127.0.0.1:19802"
			want.AccountProxies = map[string]string{}
			check := func() {
				t.Helper()
				p0ProxyBindingEqual(t, want, p0ProxyBindingStored(t, want.ID))
				p0CycleChoice(t, want, ids)
			}
			same := func(x, y []byte) bool {
				return p0ProxyGuardJSONEqual(p0ProxyScopeSnapshot(t, x), p0ProxyScopeSnapshot(t, y))
			}
			start := func() *p0Writer { return p0WriterStart(t, root) }
			blocked := func(reason string) { t.Helper(); start().finish(reason) }
			ops := &p0ProxyGuardIO{t: t, id: want.ID}
			// The worker already holds the lock when it asks for a new GET.
			begin := func(w *p0Writer, review []byte, target, value string) map[string]any {
				t.Helper()
				w.expect("read")
				current := read()
				form, err := p0ProxyScopeCandidate(current, target)
				if err != nil {
					t.Fatal(err)
				}
				if !same(review, current) {
					w.reply("changed")
					w.finish("conflict")
					return nil
				}
				form["accountProxies"].(map[string]string)[target] = value
				before, after := p0WriteDigest(t, current), p0WriteDigest(t, p0WriteExpected(t, current, form))
				w.reply(before + " " + after)
				w.expect("save")
				var record struct {
					V                    int
					ID, Before, Expected string
				}
				if data, err := os.ReadFile(filepath.Join(root, "write.pending")); err != nil || json.Unmarshal(data, &record) != nil || record.V != 1 || record.ID == "" || record.Before != before || record.Expected != after {
					t.Fatal("missing pre-dispatch marker")
				}
				return form
			}
			commit := func(form map[string]any) {
				t.Helper()
				res, err := ops.save(form)
				if err != nil || res.Code != http.StatusOK {
					t.Fatal("unexpected fixture save failure")
				}
			}
			verify := func(w *p0Writer, review []byte, form map[string]any, drift bool) {
				t.Helper()
				w.reply("accepted")
				w.expect("verify")
				blocked("unavailable")
				after := read()
				if same(p0WriteExpected(t, review, form), after) == drift {
					t.Fatal("unexpected post-save public snapshot")
				}
				w.reply(p0WriteDigest(t, after))
				if drift {
					w.finish("unknown")
				} else {
					w.finish("observed")
				}
			}
			external := func() { p0ProxyBindingSave(t, p0CycleForm(t, read(), ids[1], b), http.StatusOK) }
			w := start()
			if mode == "crash-before-intent" {
				w.expect("read")
				blocked("unavailable")
				w.crash()
				check()
				w = start()
			}
			form := begin(w, baseline, ids[0], a)
			blocked("unavailable")
			if mode == "crash-before-dispatch" {
				w.crash()
				blocked("needs-review")
				probe := p0WriterStart(t, root, "inspect")
				probe.expect("read")
				probe.reply(p0WriteDigest(t, read()))
				probe.finish("baseline-unresolved")
				blocked("needs-review")
				check()
				if ops.saves != 0 {
					t.Fatal("unexpected dispatch")
				}
				return
			}
			if mode == "external-between-read-and-save" {
				external()
				want.AccountProxies[ids[1]] = b
				check()
				delete(want.AccountProxies, ids[1])
			}
			commit(form)
			want.AccountProxies[ids[0]] = a
			switch mode {
			case "crash-after-commit":
				w.crash()
				blocked("needs-review")
			case "lost-response":
				w.reply("lost")
				w.finish("unknown")
				blocked("needs-review")
			case "readback-drift":
				external()
				want.AccountProxies[ids[1]] = b
				verify(w, baseline, form, true)
				blocked("needs-review")
			default:
				verify(w, baseline, form, false)
				if mode == "external-between-read-and-save" {
					t.Log("LIMIT: external B overwritten despite writer lock and matching readback")
				}
			}
			check()
			if ops.saves != 1 {
				t.Fatal("expected a single dispatch")
			}
			if mode == "crash-after-commit" || mode == "lost-response" || mode == "readback-drift" {
				probe := p0WriterStart(t, root, "inspect")
				probe.expect("read")
				blocked("unavailable")
				probe.reply(p0WriteDigest(t, read()))
				if mode == "readback-drift" {
					probe.finish("conflict")
					blocked("needs-review")
					check()
					return
				}
				var record struct{ ID string }
				data, err := os.ReadFile(filepath.Join(root, "write.pending"))
				if err != nil || json.Unmarshal(data, &record) != nil {
					t.Fatal("missing pending id")
				}
				probe.finish("expected " + record.ID)
				blocked("needs-review")
				stale := p0WriterStart(t, root, "confirm")
				stale.expect("approval")
				stale.reply("stale")
				stale.finish("conflict")
				if mode == "lost-response" {
					external()
					want.AccountProxies[ids[1]] = b
				}
				confirm := p0WriterStart(t, root, "confirm")
				confirm.expect("approval")
				confirm.reply(record.ID)
				confirm.expect("read")
				confirm.reply(p0WriteDigest(t, read()))
				if mode == "lost-response" {
					confirm.finish("conflict")
					blocked("needs-review")
				} else {
					confirm.finish("observed")
					p0WriterStart(t, root, "inspect").finish("no-pending")
					fresh := start()
					fresh.expect("read")
					fresh.reply("changed")
					fresh.finish("conflict")
				}
				check()
				if ops.saves != 1 {
					t.Fatal("reconciliation replayed a write")
				}
			}
			if mode != "two-writers" {
				return
			}
			// B's stale review must not dispatch. A new review preserves A and applies B.
			if begin(start(), baseline, ids[1], b) != nil || ops.saves != 1 {
				t.Fatal("stale review was accepted")
			}
			fresh := read()
			second := start()
			form = begin(second, fresh, ids[1], b)
			commit(form)
			want.AccountProxies[ids[1]] = b
			verify(second, fresh, form, false)
			check()
			if ops.saves != 2 {
				t.Fatal("expected one save per confirmed edit")
			}
		})
	}
}

func TestP0ProxyWriteLockPaths(t *testing.T) {
	t.Run("unsafe-directory", func(t *testing.T) {
		root := p0WriterRoot(t)
		if err := os.Chmod(root, 0755); err != nil {
			t.Fatal(err)
		}
		p0WriterStart(t, root).finish("unavailable")
	})
	t.Run("independent-profiles", func(t *testing.T) {
		root := p0WriterRoot(t)
		first := p0WriterStart(t, root)
		first.expect("read")
		other := p0WriterStart(t, p0WriterRoot(t))
		other.expect("read")
		p0WriterStart(t, root).finish("unavailable")
		for _, w := range []*p0Writer{first, other} {
			w.reply("changed")
			w.finish("conflict")
		}
	})
	t.Run("incomplete-marker", func(t *testing.T) {
		root := p0WriterRoot(t)
		if err := os.WriteFile(filepath.Join(root, "write.pending"), nil, 0600); err != nil {
			t.Fatal(err)
		}
		p0WriterStart(t, root).finish("needs-review")
		p0WriterStart(t, root, "inspect").finish("unknown")
		p0WriterStart(t, root).finish("needs-review")
	})
}
