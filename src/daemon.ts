import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { closeContext } from './browser/context.js';
import { DAEMON_SOCKET_PATH } from './daemon-client.js';
import { registerAllTools } from './tools/register.js';
import { TOOLS } from './tools/shared.js';
import { withErrorHandling } from './utils/errors.js';

/**
 * The daemon: the one process that owns the browser, the profile, and every
 * tool handler. Thin MCP frontends connect over the Unix socket and forward
 * calls here. It spawns nothing itself (clients spawn it), launches the
 * browser lazily on the first tool call, and exits cleanly (browser closed,
 * socket removed) shortly after its last client disconnects.
 */
const GRACE_MS = 2000;

interface DaemonRequest {
  id?: number;
  method?: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
}

export async function runDaemon(): Promise<void> {
  // A dead client's inherited stderr pipe must never crash the daemon.
  process.stdout.on('error', () => {});
  process.stderr.on('error', () => {});
  registerAllTools();
  fs.mkdirSync(path.dirname(DAEMON_SOCKET_PATH), { recursive: true });

  const clients = new Set<net.Socket>();
  let grace: NodeJS.Timeout | undefined;
  let shuttingDown = false;

  const server = net.createServer((sock) => {
    clients.add(sock);
    if (grace) {
      clearTimeout(grace);
      grace = undefined;
    }
    let buffer = '';
    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => {
      buffer += chunk;
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (line.trim()) void handle(line, sock);
      }
    });
    let goneFired = false;
    const gone = () => {
      if (goneFired) return;
      goneFired = true;
      clients.delete(sock);
      if (clients.size === 0 && !shuttingDown) {
        grace = setTimeout(() => void shutdown(), GRACE_MS);
        grace.unref();
      }
    };
    sock.on('close', gone);
    sock.on('error', gone);
  });

  async function handle(line: string, sock: net.Socket): Promise<void> {
    let req: DaemonRequest;
    try {
      req = JSON.parse(line) as DaemonRequest;
    } catch {
      return;
    }
    const reply = (obj: unknown) => {
      if (!sock.destroyed) sock.write(JSON.stringify(obj) + '\n');
    };
    try {
      if (req.method === 'ping') {
        reply({ id: req.id, result: { ok: true, pid: process.pid } });
        return;
      }
      if (req.method === 'tools/call') {
        const name = req.params?.name ?? '';
        const def = TOOLS.find((t) => t.name === name);
        if (!def) {
          reply({ id: req.id, error: { message: `unknown tool: ${name}` } });
          return;
        }
        const result = await withErrorHandling(() =>
          def.handler(req.params?.arguments ?? {}),
        );
        reply({ id: req.id, result });
        return;
      }
      reply({ id: req.id, error: { message: `unknown method: ${req.method ?? ''}` } });
    } catch (err) {
      reply({
        id: req.id,
        error: { message: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  async function shutdown(): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    if (grace) clearTimeout(grace);
    server.close();
    for (const s of clients) s.destroy();
    clients.clear();
    try {
      fs.unlinkSync(DAEMON_SOCKET_PATH);
    } catch {}
    // Guaranteed exit even if the browser close hangs: clients respawn a
    // fresh daemon on their next call either way.
    await Promise.race([
      closeContext().catch(() => {}),
      new Promise((r) => setTimeout(r, 5000)),
    ]);
    process.exit(0);
  }
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
  // A stray rejection from one request must not kill the shared daemon.
  process.on('unhandledRejection', (err) => {
    process.stderr.write(`[verdanze-daemon] unhandled rejection: ${err}\n`);
  });
  // Anything uncaught may have corrupted daemon state: shut down cleanly and
  // let the next client call respawn a fresh daemon.
  process.on('uncaughtException', (err) => {
    process.stderr.write(`[verdanze-daemon] uncaught exception: ${err}\n`);
    void shutdown();
  });

  await listen(server);
}

async function listen(server: net.Server): Promise<void> {
  const tryListen = () =>
    new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(DAEMON_SOCKET_PATH, resolve);
    });
  try {
    await tryListen();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    // Another daemon may own the socket. If it answers, this process is redundant.
    const alive = await new Promise<boolean>((resolve) => {
      const s = net.createConnection(DAEMON_SOCKET_PATH);
      let settled = false;
      const done = (ok: boolean) => {
        if (!settled) {
          settled = true;
          s.destroy();
          resolve(ok);
        }
      };
      s.once('connect', () => done(true));
      s.once('error', () => done(false));
      s.setTimeout(500, () => done(false));
    });
    if (alive) process.exit(0);
    // Stale socket from a dead daemon: remove it and bind.
    fs.unlinkSync(DAEMON_SOCKET_PATH);
    await tryListen();
  }
}
