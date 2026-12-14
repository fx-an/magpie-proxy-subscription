// THROWAWAY P0-C Ego driver. Receives task-owned Pages; no browser/profile launch.
import assert from 'node:assert/strict';
import { writeFile, realpath } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

async function instrument(page, hold) {
  await page.evaluate(holdFirstRead => {
    window.__p0Reports = [];
    window.__p0ReadHeld = false;
    window.__p0WriteAcceptedAt = 0;
    window.addEventListener('message', event => {
      if (event.data?.protocol === 'magpie-p0-bootstrap') window.__p0Reports.push({
        ...event.data, opaqueOrigin: event.origin === 'null',
        sourceIsFixture: [...document.querySelectorAll('iframe')].some(f => f.contentWindow === event.source),
      });
    });
    if (!holdFirstRead) return;
    const original = window.fetch.bind(window);
    let held = false;
    window.fetch = async (input, init) => {
      const response = await original(input, init);
      const target = new URL(typeof input === 'string' ? input : input.url, location.href);
      let body; try { body = JSON.parse(init?.body); } catch {}
      if (target.pathname === '/api/plugin-pages/options' && body) {
        if ('options' in body && response.ok) window.__p0WriteAcceptedAt = performance.now();
        if (!held && !('options' in body)) {
          held = true;
          window.__p0ReadHeld = true;
          // Keep the ACTUAL response, changing only when the parent sees it.
          await new Promise(resolveRead => { window.__p0ReleaseRead = resolveRead; });
        }
      }
      return response;
    };
  }, hold);
}

const openFixture = page => page.click('loc=role:button[name="P0 bootstrap fixture"]');
const reports = page => page.evaluate(() => window.__p0Reports);
const waitReady = async page => {
  await page.waitForFunction(() => window.__p0Reports.some(r => r.phase === 'ready' || r.phase === 'error'), undefined, { timeout: 20000 });
  const ready = (await reports(page)).find(r => r.phase === 'ready');
  assert.ok(ready, 'Real page bootstrap must reach ready');
  for (const key of ['opaqueOrigin', 'sourceIsFixture', 'fragmentRemoved', 'wrongTokenBlocked', 'adminCanaryAbsent']) assert.equal(ready[key], true, key);
  return ready;
};

export async function runFirstRunRace({ task, first, second, url, doneFile }) {
  const target = new URL(url);
  assert.equal(target.protocol, 'http:');
  assert.equal(target.hostname, '127.0.0.1');
  assert.equal(target.searchParams.get('k'), 'synthetic-p0-web-sign-in-only-not-an-admin-key');
  assert.equal(first.spaceId, task.spaceId); assert.equal(second.spaceId, task.spaceId);
  const runtime = fileURLToPath(new URL('../../../runtime/', import.meta.url)).replace(/\/$/, '');
  assert.equal(await realpath(runtime), runtime);
  assert.equal(dirname(resolve(doneFile)), runtime);
  assert.match(basename(doneFile), /^p0-bootstrap-done-\d+\.txt$/);
  try {
    await Promise.all([first.goto(url, { timeout: 60000 }), second.goto(url, { timeout: 60000 })]);
    await Promise.all([instrument(first, true), instrument(second, true)]);
    await Promise.all([openFixture(first), openFixture(second)]);
    await Promise.all([first, second].map(p => p.waitForFunction(() => window.__p0ReadHeld, undefined, { timeout: 20000 })));
    await first.evaluate(() => window.__p0ReleaseRead());
    const initial = await waitReady(first);
    assert.equal(initial.status.running, false);
    // Exercise the documented 1-second rate-limit boundary, not an arbitrary sleep.
    await first.waitForFunction(() => window.__p0WriteAcceptedAt > 0 && performance.now() - window.__p0WriteAcceptedAt > 1200, undefined, { timeout: 5000 });
    await second.evaluate(() => window.__p0ReleaseRead());
    const replacement = await waitReady(second);
    assert.notEqual(initial.status.instance, replacement.status.instance);
    assert.equal(replacement.status.running, false);
    await first.click('loc=role:button[name="Explicitly start fake core"]');
    await first.waitForFunction(() => window.__p0Reports.some(r => r.phase === 'error'), undefined, { timeout: 5000 });
    await second.click('loc=role:button[name="Explicitly start fake core"]');
    await second.waitForFunction(() => window.__p0Reports.some(r => r.phase === 'start' && r.status.running), undefined, { timeout: 5000 });
    await second.click('loc=role:button[name="Stop owned fake core"]');
    await second.waitForFunction(() => window.__p0Reports.some(r => r.phase === 'stop' && !r.status.running), undefined, { timeout: 5000 });
    const stalePage = await reports(first), currentPage = await reports(second);
    assert.equal(currentPage.find(r => r.phase === 'stop').status.starts, 1);
    await first.reload({ timeout: 60000 });
    await instrument(first, false); await openFixture(first);
    const reopened = await waitReady(first);
    assert.equal(reopened.status.instance, replacement.status.instance);
    assert.equal(reopened.status.running, false);
    const evidence = { negativeBoundary: true, stalePage, currentPage, reopened };
    await writeFile(resolve(runtime, `p0-page-race-${Date.now()}.json`), JSON.stringify(evidence, null, 2), { flag: 'wx' });
    await task.finish({ keep: [] });
    await writeFile(resolve(doneFile), 'PASS\n', { flag: 'wx' });
    return evidence;
  } catch (error) {
    // Stop this synthetic Go fixture; leave browser space for fresh observation.
    await writeFile(resolve(doneFile), 'FAIL\n', { flag: 'wx' }).catch(() => {});
    throw error;
  }
}
