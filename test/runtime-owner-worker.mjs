// Synthetic crash fixture. No core, network traffic or production profile.
import { acquireRuntimeOwner } from '../plugin/src/runtime-owner.mjs';
const owner = acquireRuntimeOwner(process.argv[2]);
setInterval(() => { void owner; }, 1000);
process.stdout.write('ready\n');
