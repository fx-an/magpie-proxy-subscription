// BUN FAKE ONLY: explicitly retain extra descriptor 4 until process exit.
// This is NOT evidence that Mihomo or any real kernel retains inherited FDs.
import assert from 'node:assert/strict';
import { fstatSync, lstatSync } from 'node:fs';
import { join } from 'node:path';

assert.equal(process.platform, 'darwin');
const [root, expectedDevice, expectedInode] = process.argv.slice(2);
const held = fstatSync(4);
const path = lstatSync(join(root, 'core.kernel-lease'));
assert.ok(held.isFile() && !path.isSymbolicLink());
assert.equal(String(held.dev), expectedDevice);
assert.equal(String(held.ino), expectedInode);
assert.equal(held.dev, path.dev);
assert.equal(held.ino, path.ino);
assert.equal(held.uid, process.getuid());
assert.equal(held.mode & 0o777, 0o600);
process.send?.({ ready: true, verifiedFd: 4, device: held.dev, inode: held.ino });
setInterval(() => {}, 1000); // No close/unlock operation; exit releases our fd.
