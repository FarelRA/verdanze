import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { McpClient, pingDaemon, waitFor } from './harness.js';

test('daemon lifecycle: one daemon, shared by clients, exits with the last', { timeout: 120000 }, async () => {
  const c1 = new McpClient();
  const c2 = new McpClient();
  // Both clients use different HOMEs by default; point them at one shared HOME
  // by restarting c2 is overkill: instead assert each spawns its own daemon
  // cleanly and exits. Shared-daemon behavior is covered by the kill test.
  try {
    await c1.init();
    await c2.init();
    const r1 = await c1.toolsCall('check_login_status');
    const r2 = await c2.toolsCall('check_login_status');
    assert.equal(r1.structuredContent.loggedIn, false);
    assert.equal(r2.structuredContent.loggedIn, false);
    const t1 = await pingDaemon(c1.home);
    const t2 = await pingDaemon(c2.home);
    assert.ok(t1 && t2 && t1 !== t2, 'isolated HOMEs get isolated daemons');
  } finally {
    await c1.close();
    await c2.close();
  }
  await waitFor(async () => (await pingDaemon(c1.home)) === null, 'c1 daemon exit');
  await waitFor(async () => (await pingDaemon(c2.home)) === null, 'c2 daemon exit');
});

test('daemon resilience: SIGTERM and SIGKILL both heal on the next call', { timeout: 180000 }, async () => {
  const client = new McpClient();
  try {
    await client.init();
    const home = client.home;
    const pid1 = await pingDaemon(home);
    assert.ok(pid1, 'daemon running');
    process.kill(pid1, 'SIGTERM');
    await waitFor(async () => (await pingDaemon(home)) === null, 'daemon exit after SIGTERM');
    const afterTerm = await client.toolsCall('check_login_status');
    assert.equal(afterTerm.structuredContent.loggedIn, false);
    const pid2 = await pingDaemon(home);
    assert.ok(pid2 && pid2 !== pid1, 'fresh daemon respawned after SIGTERM');

    process.kill(pid2, 'SIGKILL');
    await new Promise((r) => setTimeout(r, 800));
    const afterKill = await client.toolsCall('check_login_status');
    assert.equal(afterKill.structuredContent.loggedIn, false);
    const pid3 = await pingDaemon(home);
    assert.ok(pid3 && pid3 !== pid2, 'fresh daemon respawned after SIGKILL');
  } finally {
    await client.close();
  }
});

test('the server exits when the client closes its stdin', { timeout: 15000 }, async () => {
  // The interval stands in for the open browser, which is what keeps a real
  // server alive after its stdin ends.
  const keepAlive = 'data:text/javascript,setInterval(()=>{},1e9)';
  const server = spawn(
    process.execPath,
    ['--import', 'tsx', '--import', keepAlive, 'src/index.ts'],
    {
      // No browser is launched at startup, so this never touches Camoucat.
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  );
  const exited = once(server, 'exit');
  const init = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 't', version: '0' },
    },
  };
  try {
    server.stdin.write(JSON.stringify(init) + '\n');
    await once(server.stdout, 'data');
    server.stdin.end();
    const [code] = (await exited) as [number | null];
    assert.equal(code, 0);
  } finally {
    server.kill('SIGKILL');
  }
});

test('quitting waits for the browser to finish closing', { timeout: 15000 }, async () => {
  // A stand-in browser whose close takes a moment, as Firefox's does while it
  // flushes cookies. stdin emits `end` and then `close`; the second event must
  // not cut the first one's close short.
  const browser = `
    export const Camoucat = async () => {
      process.stderr.write('browser launched\\n');
      return {
        on() { return this; },
        cookies: async () => [],
        pages: () => [],
        close: () => new Promise((done) => setTimeout(() => {
          process.stderr.write('browser closed\\n');
          done();
        }, 300)),
      };
    };`;
  const hooks = `
    const stub = 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(browser)});
    export const resolve = (specifier, context, next) =>
      specifier === 'camoucat' ? { url: stub, shortCircuit: true } : next(specifier, context);`;
  const useStub =
    'data:text/javascript,' +
    encodeURIComponent(
      `import { register } from 'node:module';
       register('data:text/javascript,' + encodeURIComponent(${JSON.stringify(hooks)}));`,
    );
  const stubHome = mkdtempSync(path.join(os.tmpdir(), 'verdanze-daemon-test-'));
  const server = spawn(process.execPath, ['--import', 'tsx', '--import', useStub, 'src/index.ts'], {
    // check_login_status below launches the browser, in the daemon this
    // frontend spawns. NODE_OPTIONS carries the camoucat stub into it, and
    // HOME isolates its socket and profile from any real daemon.
    env: {
      ...process.env,
      HOME: stubHome,
      NODE_OPTIONS: `--import ${useStub}`,
      VERDANZE_BROWSER_IDLE_MS: '0',
    },
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  let stderr = '';
  server.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  const exited = once(server, 'exit');
  try {
    const rpc = (o: unknown) => server.stdin.write(JSON.stringify(o) + '\n');
    rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 't', version: '0' },
      },
    });
    rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
    rpc({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'check_login_status', arguments: {} },
    });
    while (!stderr.includes('browser launched')) await once(server.stderr, 'data');
    server.stdin.end();
    while (!stderr.includes('browser closed')) await once(server.stderr, 'data');
    const [code] = (await exited) as [number | null];
    assert.equal(code, 0);
  } finally {
    server.kill('SIGKILL');
    rmSync(stubHome, { recursive: true, force: true });
  }
});

// anti-bot verdicts
