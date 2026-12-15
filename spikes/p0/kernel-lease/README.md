# P0-E inherited kernel-lock mechanism probe

**THROWAWAY; Darwin + existing Bun 1.4.2 + synthetic child only. Not a product lease or real-core validation.**

The [actual host × directory-lease experiment](../host-lease/README.md) preserves
an important negative result: stock can exit the Bun host normally, kill its
remaining descendants, and leave an atomic-mkdir lease behind. A successful
child-tree cleanup therefore does not make that directory lease recoverable.

This [small independent probe](probe.mjs) asks a narrower question: can a kernel
lock remain with the fake core after its launcher dies, then become available
only after that core exits, without deleting a lock, trusting a PID or starting
a daemon?

```sh
.tools/bun-1.4.2/bun spikes/p0/kernel-lease/probe.mjs
```

Observed on darwin/arm64:

1. Existing Bun can call system `flock` through `bun:ffi`; an invalid descriptor
   is rejected. No downloaded helper or library was required.
2. The owned launcher exclusively locks a new private file, duplicates its open
   file description into child fd3 with numeric stdio, then **closes** its own
   descriptor. It never calls LOCK_UN: that would release the shared lock.
3. The fake core actually fstats fd3 and checks the same inode before readiness.
   A distinct open-file-description contender cannot acquire it.
4. The harness kills only its own launcher ChildProcess handle. After its exit,
   another acquisition is still rejected while the fake core retains fd3.
5. A nonce file asks only this bounded fake core to exit. The core never closes
   or unlocks fd3 explicitly. After process exit the same contender can acquire
   the **same persistent inode**, without unlink, replacement or stale takeover.

The emitted evidence contains only booleans. All files are in an owned private
runtime subdirectory. The fake child has a ten-second bound; the harness sends
its stop marker in finally, closes its own descriptors, and never searches or
kills a process by name or an unrelated PID. It has no network listener or
proxy behavior. This is a cooperative same-UID experiment, not hostile
same-UID filesystem protection.

## Limits

- This isolated probe initially uses fd3; the separate stock-host candidate must
  retain IPC at fd3 and test its lock at fd4. Passing this file alone does not
  prove stock-host integration.
- **No actual Mihomo binary has been executed.** It must independently be shown
  to retain an inherited descriptor through real initialization, readiness,
  stop and crash behavior before this can inform a supported design.
- `flock`/FFI availability and file identity/path/permission behavior must fail
  closed; no Windows/Linux behavior is inferred from Darwin. No cross-platform
  fallback or production API is added.
- This does not provide a durable store transaction, first-run options CAS,
  controller authentication, port ownership, stable TCP entry, automatic core
  restart, unknown account-write recovery or Magpie-main-process recovery.
- Keeping this mechanism as product code requires the design/implementation
  gate. The existing conservative directory lease and its negative tests remain
  unchanged.
