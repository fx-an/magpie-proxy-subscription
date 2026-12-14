// Synthetic CLI/host competitor. Importing does not acquire or spawn anything.
import { acquireLease } from './lease.mjs';
import { FakeRuntime } from './runtime.mjs';

const runtime = new FakeRuntime();
let lease;
let operations = Promise.resolve();
async function stopOwned() {
  await runtime.stop();
  if (lease) { await lease.release(); lease = undefined; }
}
process.on('message', message => {
  operations = operations.then(async () => {
    try {
      let result;
      if (message.action === 'status') result = runtime.status();
      else if (message.action === 'acquire') {
        lease = await acquireLease(message.root);
        if (message.startCore === true) await runtime.start();
        result = { acquired: true, ...runtime.status() };
      } else if (message.action === 'release') { await stopOwned(); result = runtime.status(); }
      else if (message.action === 'shutdown') { await stopOwned(); result = runtime.status(); }
      else throw new Error('Unknown synthetic command');
      process.send?.({ id: message.id, result });
    } catch (err) { process.send?.({ id: message.id, error: err.code || 'WORKER_ERROR', ...runtime.status() }); }
    if (message.action === 'shutdown') process.disconnect();
  });
});
process.once('SIGTERM', () => { operations.then(stopOwned).finally(() => process.exit(0)); });
process.send?.({ ready: true });
