// THROWAWAY: one-process ownership only. No cross-process lease or recovery.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const fakeCore = fileURLToPath(new URL('./fake-core.mjs', import.meta.url));

export class FakeRuntime {
  child = null;
  pending = null;
  stopping = null;
  starts = 0;

  status() { return { running: this.child !== null, starts: this.starts }; }

  async start() {
    if (this.stopping) await this.stopping;
    if (this.pending) return this.pending;
    if (this.child) return;
    this.pending = this.boot();
    try { await this.pending; } finally { this.pending = null; }
  }

  async boot() {
    const child = spawn(process.execPath, [fakeCore], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      // Child receives no credentials or parent environment.
      env: {}, detached: false,
    });
    this.child = child;
    this.starts++;
    child.once('exit', () => { if (this.child === child) this.child = null; });
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => done(new Error('Fake core startup timed out')), 2000);
        const onMessage = message => { if (message?.ready === true) done(); };
        const onError = () => done(new Error('Fake core failed'));
        const onExit = () => done(new Error('Fake core exited'));
        function done(error) {
          clearTimeout(timer); child.off('message', onMessage); child.off('error', onError); child.off('exit', onExit);
          error ? reject(error) : resolve();
        }
        child.on('message', onMessage); child.once('error', onError); child.once('exit', onExit);
      });
    } catch (error) { await this.terminate(child); throw error; }
  }

  async terminate(child) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        // One more bounded wait, no detach or unrelated PID cleanup.
        const final = setTimeout(() => reject(new Error('Owned child failed to exit')), 1000);
        child.once('exit', () => { clearTimeout(final); resolve(); });
      }, 1000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      child.kill('SIGTERM');
    });
  }

  async stop() {
    if (this.stopping) return this.stopping;
    this.stopping = (async () => {
      if (this.pending) await this.pending.catch(() => {});
      const child = this.child;
      if (child) await this.terminate(child);
    })();
    try { await this.stopping; } finally { this.stopping = null; }
  }
}
