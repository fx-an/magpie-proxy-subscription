import { openProfile } from '../plugin/index.mjs';
const [root, source] = process.argv.slice(2);
const store = await openProfile(root, new Uint8Array(32).fill(7));
console.log(JSON.stringify(store.beginRefresh(source)));
for await (const line of console) { if (line === 'stop') break; }
store.close();
