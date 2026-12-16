// Integration-test adapter only. All options originate in the isolated Go
// fixture. This local HTTP server and its PID oracle are not product APIs.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { openProfile, coreBackend } from '../../plugin/index.mjs';
import { coreRuntime } from '../../plugin/src/core-runtime.mjs';
import { assertPrivateDirectory, createPrivateDirectory } from '../../plugin/src/filesystem.mjs';

export default { server: async (_input, options) => {
  const { root, archive, port, exitPort, token } = options;
  assertPrivateDirectory(root);
  for (const name of ['runtime', 'registry']) {
    const path = join(root, name);
    if (!existsSync(path)) createPrivateDirectory(path);
    assertPrivateDirectory(path);
  }
  const { openCoreRegistry, attachHostRuntime } = await coreBackend();
  const registry = openCoreRegistry(join(root, 'registry'));
  const imported = registry.importArchive(archive);
  registry.activate(imported.id, registry.active().generation);
  const store = await openProfile(join(root, 'profile'), new Uint8Array(32).fill(29));
  let exit = store.view().exits[0];
  if (!exit) {
    const source = store.addSource('Synthetic host fixture', 'https://example.invalid/list');
    store.publishSubscription(store.beginRefresh(source), 'socks5://192.0.2.1:1080#Synthetic');
    const node = store.view().nodes[0];
    const id = store.createExit('Synthetic exit', { source, revision: node.revision, node: node.id }, exitPort);
    store.setEnabled(id, 1, true); exit = store.view().exits[0];
  }
  const children = [];
  const runtime = coreRuntime({ launch(binary, args, settings) {
    const child = spawn(binary, args, settings); children.push(child); return child;
  } })({ directory: join(root, 'runtime'), store, registry });
  const session = attachHostRuntime(runtime);
  let closed = false;
  const server = Bun.serve({ hostname: '127.0.0.1', port, async fetch(request) {
    const url = new URL(request.url);
    if (request.headers.get('host') !== `127.0.0.1:${port}` || request.headers.has('origin'))
      return new Response(null, { status: 403 });
    if (request.headers.get('authorization') !== `Bearer ${token}`) return new Response(null, { status: 401 });
    if (url.search || !['/status', '/start', '/close'].includes(url.pathname)) return new Response(null, { status: 404 });
    if (url.pathname === '/status' && request.method === 'GET')
      return Response.json({ status: session.status(), starts: children.length, closed });
    if (request.method !== 'POST' || request.headers.get('content-length') !== '16' ||
        await request.text() !== '{"confirm":true}') return new Response(null, { status: 400 });
    try {
      if (url.pathname === '/start') {
        const status = await session.start(exit.id, exit.generation);
        return Response.json({ status, pid: children.at(-1).pid });
      }
      if (url.pathname === '/close') {
        await session.close(); store.close(); registry.close(); closed = true;
        return Response.json({ closed });
      }
      return new Response(null, { status: 404 });
    } catch (error) {
      const code = ['RUNTIME_OWNER_UNAVAILABLE', 'RUNTIME_INTERRUPTED', 'RUNTIME_CLOSED'].includes(error.message)
        ? error.message : 'FIXTURE_FAILED';
      return Response.json({ error: code }, { status: 409 });
    }
  } });
  process.once('exit', () => server.stop(true));
  return {};
} };
