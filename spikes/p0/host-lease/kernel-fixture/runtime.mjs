// THROWAWAY: inherit fd4; fd3 remains IPC. Only own child handle is stopped.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FakeRuntime } from '../../runtime/runtime.mjs';
import { acquireKernelDescriptor } from './lease.mjs';

const fakeCore = fileURLToPath(new URL('./core.mjs', import.meta.url));
export class KernelFdRuntime extends FakeRuntime {
  constructor(root) { super(); this.root = root; }
  inode = null;
  device = null;
  parentDescriptorClosed = false;
  coreFdVerified = false;
  status() {
    return { ...super.status(), inode: this.inode, device: this.device,
      parentDescriptorClosed: this.parentDescriptorClosed, coreFdVerified: this.coreFdVerified };
  }
  async boot() {
    const descriptor = acquireKernelDescriptor(this.root);
    this.inode = descriptor.inode;
    this.device = descriptor.device;
    this.parentDescriptorClosed = false;
    this.coreFdVerified = false;
    let child;
    try {
      child = spawn(process.execPath, [fakeCore, this.root, String(descriptor.device), String(descriptor.inode)], {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc', descriptor.fd], env: {}, detached: false,
      });
      this.child = child;
      child.once('exit', () => { if (this.child === child) this.child = null; });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => done(new Error('Kernel fake core startup timed out')), 3000);
        const onSpawn = () => {
          try {
            descriptor.close(); // CLOSE ONLY. LOCK_UN would unlock child's copy too.
            this.parentDescriptorClosed = true;
            this.starts++;
          } catch (error) { done(error); }
        };
        const onMessage = message => {
          if (message?.ready === true && message.verifiedFd === 4 &&
              message.inode === descriptor.inode && message.device === descriptor.device && this.parentDescriptorClosed) {
            this.coreFdVerified = true;
            done();
          }
        };
        const onError = () => done(new Error('Kernel fake core failed'));
        const onExit = () => done(new Error('Kernel fake core exited before fd verification'));
        const done = error => {
          clearTimeout(timer);
          child.off('spawn', onSpawn); child.off('message', onMessage);
          child.off('error', onError); child.off('exit', onExit);
          error ? reject(error) : resolve();
        };
        child.once('spawn', onSpawn); child.on('message', onMessage);
        child.once('error', onError); child.once('exit', onExit);
      });
    } catch (error) {
      if (child?.pid) await this.terminate(child);
      throw error;
    } finally { descriptor.close(); }
  }
}
