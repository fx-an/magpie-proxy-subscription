// Explicit backend registration. Importing the module does not attach a
// process listener, open a profile, or start a core.
export function hostRuntime({ host = process } = {}) {
  const attached = new WeakMap();
  return function attachHostRuntime(runtime) {
    if (!runtime || !['start', 'stop', 'switchSnapshot', 'status', 'close', 'interrupt'].every(name => typeof runtime[name] === 'function'))
      throw new Error('INVALID_HOST_RUNTIME');
    if (attached.has(runtime)) return attached.get(runtime);
    let closing;
    // Stock calls process.exit() without awaiting plugin cleanup. Do not
    // replace it, consume its stdin, or change shared signal semantics.
    const exiting = () => { runtime.interrupt(); };
    host.once('exit', exiting);
    const session = Object.freeze({
      start: (id, generation) => closing ? Promise.reject(new Error('RUNTIME_CLOSED')) : runtime.start(id, generation),
      stop: (id, generation) => closing ? Promise.reject(new Error('RUNTIME_CLOSED')) : runtime.stop(id, generation),
      switchSnapshot: (id, generation, selected) => closing
        ? Promise.reject(new Error('RUNTIME_CLOSED')) : runtime.switchSnapshot(id, generation, selected),
      status: () => runtime.status(),
      close() {
        if (!closing) {
          try {
            closing = Promise.resolve(runtime.close()).then(() => { host.removeListener('exit', exiting); });
          } catch (error) { closing = Promise.reject(error); }
        }
        return closing;
      },
    });
    attached.set(runtime, session);
    return session;
  };
}

export const attachHostRuntime = hostRuntime();
