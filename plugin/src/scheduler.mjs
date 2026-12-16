// Explicitly started by the backend. A timer never keeps an otherwise idle
// host alive. Each poll runs a bounded batch, with one active batch per handle.
export function refreshScheduler(run, { pollMs = 1000 } = {}) {
  if (!Number.isInteger(pollMs) || pollMs < 10 || pollMs > 60000) throw new Error('INVALID_SCHEDULER_OPTIONS');
  const controller = new AbortController();
  let timer, active, stopped = false, lastError = null;
  function arm() {
    timer = setTimeout(() => { timer = undefined; void runOnce(); }, pollMs);
    timer.unref();
  }
  function runOnce() {
    if (stopped) return Promise.resolve(0);
    if (active) return active;
    clearTimeout(timer);
    lastError = null;
    active = (async () => {
      let count = 0;
      while (count < 10 && !controller.signal.aborted && await run(controller.signal)) count++;
      return count;
    })().catch(() => { lastError = 'SCHEDULER_FAILED'; return 0; }).finally(() => {
      active = undefined;
      if (!stopped) arm();
    });
    return active;
  }
  arm();
  return {
    runOnce,
    get status() { return { running: !stopped, busy: !!active, last_error: lastError }; },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      controller.abort();
      await active;
    },
  };
}
