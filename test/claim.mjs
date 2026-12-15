import { openProfile } from '../plugin/index.mjs';
const [root, id] = process.argv.slice(2);
const profile = await openProfile(root, new Uint8Array(32).fill(7));
try {
  console.log('ready');
  for await (const line of console) {
    if (line !== 'go') throw new Error('BAD_SIGNAL');
    try { profile.setEnabled(id, 1, true); console.log('enabled'); }
    catch (err) { if (err.message !== 'EXIT_LIMIT') throw err; console.log('limit'); }
    break;
  }
} finally { profile.close(); }
