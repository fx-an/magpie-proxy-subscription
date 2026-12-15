// Test-only pipe adapter. Go serves a fixed synthetic provider in its isolated
// HOME and returns verdicts only. There are no network endpoints or secrets.
import { reconcile, reviewedWrite } from './write-lock.mjs';
import { basename, dirname } from 'node:path';
import assert from 'node:assert/strict';
const root = process.argv[2];
assert.equal(basename(root), 'p0-writers');
assert.equal(dirname(root), process.env.HOME);
const input = console[Symbol.asyncIterator]();
async function request(action) {
  console.log(action);
  const response = await input.next();
  if (response.done) throw new Error('fixture disconnected');
  return response.value;
}
const mode = process.argv[3];
if (mode === 'inspect' || mode === 'confirm') {
  const approval = mode === 'confirm' ? await request('approval') : undefined;
  console.log(await reconcile(root, () => request('read'), approval));
  process.exit(0);
}
assert.equal(mode, undefined);
const status = await reviewedWrite(root, {
  recheck: async () => {
    // A second request in this same Bun process also opens a distinct fd.
    let entered = false;
    const competing = await reviewedWrite(root, { recheck() { entered = true; return 'changed'; } });
    assert.equal(competing, 'unavailable');
    assert.equal(entered, false);
    const [before, expected] = (await request('read')).split(' ');
    return { before, expected };
  },
  save: () => request('save'),
  verify: () => request('verify'),
});
console.log(status);
process.exit(0);
