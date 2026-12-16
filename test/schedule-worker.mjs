import { once } from 'node:events';
import { openProfile } from '../plugin/index.mjs';
const [root, mode] = process.argv.slice(2);
const key = Buffer.from(process.env.SCHEDULE_FIXTURE_KEY, 'base64');
const store = await openProfile(root, key);
key.fill(0);
try {
  process.stdout.write('ready\n');
  await once(process.stdin, 'data');
  const scheduler = store.startScheduler({pollMs:60000}, async () => {
    process.stdout.write('fetched\n');
    if (mode === 'crash') await new Promise(()=>{});
    return Buffer.from('http://proxy.invalid:80#Synthetic');
  });
  process.stdout.write(`processed ${await scheduler.runOnce()}\n`);
  await scheduler.stop();
} finally { store.close(); }
process.stdin.destroy();
