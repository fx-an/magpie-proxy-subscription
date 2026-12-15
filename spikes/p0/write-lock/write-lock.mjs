// P0-H, Darwin/Bun fixture. Use a dedicated private directory per profile,
// separate from any core's directory. Only cooperative writers participate.
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { acquireKernelDescriptor } from '../host-lease/kernel-fixture/lease.mjs';

const digest = /^[a-f0-9]{64}$/;
function markPending(path, before, expected) {
  const fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try {
    writeFileSync(fd, JSON.stringify({ v: 1, id: randomUUID(), before, expected }) + '\n');
    fsyncSync(fd);
    return fstatSync(fd);
  } finally { closeSync(fd); }
}
function clearPending(path, intent) {
  const found = lstatSync(path);
  if (!found.isFile() || found.nlink !== 1 || found.dev !== intent.dev || found.ino !== intent.ino) return 'unknown';
  unlinkSync(path); // Only the marker. Never unlink the lock inode.
  return 'observed';
}
async function withLease(root, action) {
  let lease;
  try { lease = acquireKernelDescriptor(root); }
  catch { return 'unavailable'; } // Busy and unsafe paths both fail closed.
  try { return await action(join(root, 'write.pending')); }
  catch { return 'unknown'; }
  finally { lease.close(); }
}
export function reviewedWrite(root, io) {
  return withLease(root, async pending => {
    if (lstatSync(pending, { throwIfNoEntry: false })) return 'needs-review';
    const review = await io.recheck();
    if (!review || !digest.test(review.before) || !digest.test(review.expected) || review.before === review.expected) return 'conflict';
    const intent = markPending(pending, review.before, review.expected);
    if (await io.save() !== 'accepted') return 'unknown';
    if (await io.verify() !== review.expected) return 'unknown';
    return clearPending(pending, intent);
  });
}

// A preview never unlocks writes. Explicit acknowledgement is a separate call
// with a fresh read, under the same lock. There is no save callback here.
export function reconcile(root, readDigest, confirmation) {
  return withLease(root, async pending => {
    const st = lstatSync(pending, { throwIfNoEntry: false });
    if (!st) return 'no-pending';
    if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid() || (st.mode & 0o777) !== 0o600 || st.size > 512) return 'unknown';
    const fd = openSync(pending, constants.O_RDONLY | constants.O_NOFOLLOW);
    let record;
    try {
      const opened = fstatSync(fd);
      if (opened.dev !== st.dev || opened.ino !== st.ino) return 'unknown';
      record = JSON.parse(readFileSync(fd, 'utf8'));
    } finally { closeSync(fd); }
    if (record.v !== 1 || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(record.id) ||
        !digest.test(record.before) || !digest.test(record.expected) || record.before === record.expected) return 'unknown';
    if (confirmation !== undefined && confirmation !== record.id) return 'conflict';
    const now = await readDigest();
    if (!digest.test(now)) return 'unknown';
    if (now === record.before) return 'baseline-unresolved'; // A late request may still commit.
    if (now !== record.expected) return 'conflict';
    if (confirmation === undefined) return `expected ${record.id}`;
    return clearPending(pending, st);
  });
}
