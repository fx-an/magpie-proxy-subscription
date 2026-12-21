import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { listenPageServer } from '../plugin/src/page-listener.mjs';

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const close = server => new Promise(resolve => server.close(resolve));

test('replacement page listener waits for the old listener to release the same port', async t => {
  const old = http.createServer();
  await listen(old);
  const port = old.address().port, replacement = http.createServer();
  t.after(() => { old.close(); replacement.close(); });
  const release = setTimeout(() => old.close(), 120);
  t.after(() => clearTimeout(release));
  await listenPageServer(replacement, port, { timeoutMs: 4000, retryMs: 25 });
  assert.equal(replacement.address().port, port);
  assert.equal(replacement.address().address, '127.0.0.1');
  assert.equal(replacement.listenerCount('error'), 0);
  assert.equal(replacement.listeners('listening').some(listener => listener.name === 'ready'), false);
  await close(replacement);
});

test('occupied port fails within its bound and never adopts or stops the foreign service', async t => {
  const foreign = http.createServer(), candidate = http.createServer();
  await listen(foreign);
  t.after(() => { foreign.close(); candidate.close(); });
  const port = foreign.address().port, start = performance.now();
  await assert.rejects(listenPageServer(candidate, port, { timeoutMs: 150, retryMs: 25 }), error => {
    assert.equal(error.code, 'EADDRINUSE');
    assert.equal(error.message, 'PAGE_SERVICE_LISTEN_FAILED (EADDRINUSE)');
    return true;
  });
  assert(performance.now() - start < 4000);
  assert.equal(candidate.address(), null);
  assert.equal(foreign.address().port, port);
});

test('permission and unknown listener failures are immediate, sanitized and leave no handlers', async () => {
  for (const synchronous of [false, true]) for (const code of ['EACCES', 'EPERM', 'SECRET_VALUE']) {
    const server = new EventEmitter();
    let calls = 0, closed = false;
    server.listen = () => {
      calls++;
      const error = Object.assign(new Error('private /path credential'), { code });
      if (synchronous) throw error;
      queueMicrotask(() => server.emit('error', error));
    };
    server.close = () => { closed = true; };
    await assert.rejects(listenPageServer(server, 3477), error => {
      assert.equal(error.code, code === 'SECRET_VALUE' ? 'UNKNOWN' : code);
      assert.doesNotMatch(error.message, /private|credential|SECRET_VALUE/);
      return true;
    });
    assert.equal(calls, 1);
    assert.equal(closed, true);
    assert.equal(server.listenerCount('error'), 0);
    assert.equal(server.listenerCount('listening'), 0);
  }
});
