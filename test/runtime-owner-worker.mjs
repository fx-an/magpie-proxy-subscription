// Synthetic crash fixture. No core, network traffic or production profile.
import { acquireRuntimeOwner } from '../plugin/src/runtime-owner.mjs';
const owner = acquireRuntimeOwner(process.argv[2]);
setInterval(() => { void owner; }, 1000);
// A live process must keep its OS lease even when the caller no longer uses
// its handle between operations.
Bun.gc(true);
process.stdout.write('ready\n');
