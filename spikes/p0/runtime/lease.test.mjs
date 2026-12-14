// No Magpie/Mihomo or user paths; all locks live inside owned synthetic fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, readFile, lstat, readdir, realpath, rm, unlink, rename } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { acquireLease } from './lease.mjs';

const workerPath = fileURLToPath(new URL('./lease-worker.mjs', import.meta.url));
const options = { timeout: 12000 };
const limited = (promise, milliseconds, why) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(why)), milliseconds);
  promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
});

async function fixture(t) {
  const prefix = join(await realpath(tmpdir()), 'magpie-p0-lease-');
  const root = await mkdtemp(prefix);
  const marker = randomBytes(32).toString('hex');
  await writeFile(join(root, 'fixture-owner.json'), marker, { mode: 0o600, flag: 'wx' });
  const workers = [];
  t.after(async () => {
    // No asynchronous work may outlive cleanup; stop only our ChildProcess handles.
    const failures = [];
    for (const worker of workers) {
      try { await worker.close(); } catch (err) { failures.push(err); }
    }
    assert.equal(await realpath(root), resolve(root));
    assert.ok(root.startsWith(prefix) && root.length > prefix.length);
    assert.equal(await readFile(join(root, 'fixture-owner.json'), 'utf8'), marker);
    // Verified fixture ownership permits removing intentionally stale test data;
    // production lease.release never does recursive removal or stale recovery.
    await rm(root, { recursive: true });
    if (failures.length) throw new AggregateError(failures, 'Owned worker cleanup failed');
  });
  return { root, async worker() {
    const child = spawn(process.execPath, [workerPath], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: {}, detached: false });
    let serial = 0;
    const waiting = new Map();
    let readyResolve;
    const ready = new Promise(resolve => { readyResolve = resolve; });
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.on('message', message => {
      if (message.ready) readyResolve();
      else { waiting.get(message.id)?.(message); waiting.delete(message.id); }
    });
    const object = {
      child,
      async ask(action, extra = {}) {
        const id = ++serial;
        const answer = new Promise(resolve => waiting.set(id, resolve));
        child.send({ id, action, root, ...extra });
        return limited(answer, 2500, 'Synthetic worker response timed out');
      },
      async close() {
        if (child.exitCode !== null || child.signalCode !== null) return;
        try { await object.ask('shutdown'); await limited(exited, 2500, 'Worker shutdown timed out'); }
        catch (err) {
          child.kill('SIGTERM');
          await limited(exited, 3000, 'Owned worker SIGTERM cleanup timed out');
          throw err;
        }
      },
      async crashWithoutCore() {
        const status = await object.ask('status');
        assert.equal(status.result.running, false);
        child.kill('SIGKILL');
        await limited(exited, 2500, 'Synthetic crash timed out');
      },
    };
    workers.push(object);
    await limited(ready, 2500, 'Worker load timed out');
    return object;
  } };
}

test('CLI-style module loading acquires no lock and starts no core', options, async t => {
  const f = await fixture(t);
  const workers = await Promise.all(Array.from({ length: 3 }, () => f.worker()));
  for (const worker of workers) assert.deepEqual((await worker.ask('status')).result, { running: false, starts: 0 });
  assert.deepEqual(await readdir(f.root), ['fixture-owner.json']);
});

test('eight independent processes contend: one lease/core, seven refused without spawning', options, async t => {
  const f = await fixture(t);
  const workers = await Promise.all(Array.from({ length: 8 }, () => f.worker()));
  const answers = await Promise.all(workers.map(worker => worker.ask('acquire', { startCore: true })));
  const winners = answers.map((answer, index) => ({ answer, worker: workers[index] })).filter(x => x.answer.result?.acquired);
  assert.equal(winners.length, 1);
  assert.equal(winners[0].answer.result.starts, 1);
  for (const answer of answers.filter(a => a.error)) {
    assert.equal(answer.error, 'LEASE_HELD');
    assert.equal(answer.starts, 0);
    assert.equal(answer.running, false);
  }
  assert.equal(answers.filter(a => a.error).length, 7);
  assert.equal((await winners[0].worker.ask('release')).result.running, false);
  const retry = await workers.find(w => w !== winners[0].worker).ask('acquire', { startCore: true });
  assert.equal(retry.result.acquired, true);
});

test('normal release permits reacquisition; old handle cannot delete a new owner', options, async t => {
  const f = await fixture(t);
  const old = await acquireLease(f.root);
  await old.release();
  const next = await acquireLease(f.root);
  const record = join(f.root, 'core.lease', 'owner.json');
  const newContents = await readFile(record, 'utf8');
  await assert.rejects(old.release(), { code: 'LEASE_ALREADY_RELEASED' });
  assert.equal(await readFile(record, 'utf8'), newContents);
  await assert.rejects(acquireLease(f.root), { code: 'LEASE_HELD' });
  await next.release();
});

test('observed directory generation replacement prevents the old owner deleting the new record', options, async t => {
  const f = await fixture(t);
  const old = await acquireLease(f.root);
  const directory = join(f.root, 'core.lease');
  const retired = join(f.root, 'retired-lease-fixture');
  // Deliberate test-only tampering, never an implementation recovery strategy.
  assert.equal(await realpath(directory), directory);
  assert.equal(resolve(retired), join(f.root, 'retired-lease-fixture'));
  await rename(directory, retired);
  const next = await acquireLease(f.root);
  const record = join(directory, 'owner.json');
  const before = await readFile(record, 'utf8');
  await assert.rejects(old.release(), { code: 'LEASE_OWNERSHIP_LOST' });
  assert.equal(await readFile(record, 'utf8'), before);
  await next.release();
});

test('crashed lease holder without a core leaves stale lock that is never auto-recovered', options, async t => {
  const f = await fixture(t);
  const worker = await f.worker();
  assert.equal((await worker.ask('acquire', { startCore: false })).result.acquired, true);
  const record = join(f.root, 'core.lease', 'owner.json');
  const before = await readFile(record, 'utf8');
  await worker.crashWithoutCore();
  await assert.rejects(acquireLease(f.root), { code: 'LEASE_HELD' });
  assert.equal(await readFile(record, 'utf8'), before);
});

test('different owner nonce refuses cleanup and preserves the record', options, async t => {
  const f = await fixture(t);
  const lease = await acquireLease(f.root);
  const record = join(f.root, 'core.lease', 'owner.json');
  const replacement = JSON.stringify({ version: 1, nonce: randomBytes(32).toString('base64url') });
  await writeFile(record, replacement);
  await assert.rejects(lease.release(), { code: 'LEASE_OWNERSHIP_LOST' });
  assert.equal(await readFile(record, 'utf8'), replacement);
  await assert.rejects(acquireLease(f.root), { code: 'LEASE_HELD' });
});

for (const damage of ['malformed', 'missing', 'unexpected-entry']) {
  test(`${damage} metadata fails closed and is never guessed away`, options, async t => {
    const f = await fixture(t);
    const lease = await acquireLease(f.root);
    const directory = join(f.root, 'core.lease');
    const record = join(directory, 'owner.json');
    // Each destructive fixture change uses the exact resolved owned path.
    assert.equal(await realpath(directory), directory);
    if (damage === 'malformed') await writeFile(record, '{broken');
    else if (damage === 'missing') { assert.equal(resolve(record), join(f.root, 'core.lease', 'owner.json')); await unlink(record); }
    else await writeFile(join(directory, 'foreign-file'), 'do not delete');
    await assert.rejects(lease.release(), { code: 'LEASE_OWNERSHIP_LOST' });
    assert.ok((await lstat(directory)).isDirectory());
    await assert.rejects(acquireLease(f.root), { code: 'LEASE_HELD' });
    if (damage === 'unexpected-entry') assert.equal(await readFile(join(directory, 'foreign-file'), 'utf8'), 'do not delete');
  });
}
