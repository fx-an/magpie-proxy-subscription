import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [mode, root] = process.argv.slice(2);
const denied = Object.keys(process.env).filter(key => !['HOME','USERPROFILE','TMPDIR','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_DATA_HOME'].includes(key));
if (denied.length) process.exit(3);
if (mode === 'reject') {
  process.stderr.write('synthetic-password config and token diagnostic\n');
  process.exit(1);
} else if (mode === 'flood') {
  process.stdout.write('x'.repeat(10000));
  process.stderr.write('synthetic-password'.repeat(1000));
} else if (mode === 'wait') {
  writeFileSync(join(root, 'worker.ready'), 'ready', {mode:0o600});
  process.stdout.write('ready\n');
  setInterval(()=>{},1000);
} else {
  const config=JSON.parse(readFileSync(join(root,'config.json')));
  if (config.rules[0] !== 'MATCH,selected') process.exit(2);
  process.stdout.write('configuration accepted\n');
}
