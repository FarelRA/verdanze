import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

/**
 * Thin-client side of the daemon: one daemon process owns the browser and
 * the profile; every MCP frontend connects to it over a Unix socket and
 * forwards tool calls. The first frontend spawns the daemon (detached);
 * every other frontend just attaches. The daemon exits on its own when the
 * last client disconnects.
 */
export const DAEMON_SOCKET_PATH = path.join(os.homedir(), '.verdanze', 'daemon.sock');

type Pending = { resolve: (r: CallToolResult) => void; reject: (e: Error) => void };

let socket: net.Socket | null = null;
let buffer = '';
let nextId = 1;
const pending = new Map<number, Pending>();
let connecting: Promise<void> | null = null;
let closed = false;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function failPending(err: Error): void {
  for (const p of pending.values()) p.reject(err);
  pending.clear();
}

function wireSocket(s: net.Socket): void {
  closed = false;
  socket = s;
  buffer = '';
  s.setEncoding('utf8');
  s.on('data', (chunk: string) => {
    buffer += chunk;
    let idx: number;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (!line.trim()) continue;
      let msg: { id?: number; result?: CallToolResult; error?: { message?: string } };
      try {
        msg = JSON.parse(line) as typeof msg;
      } catch {
        continue;
      }
      if (msg.id === undefined) continue;
      const p = pending.get(msg.id);
      if (!p) continue;
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message ?? 'daemon error'));
      else p.resolve(msg.result as CallToolResult);
    }
  });
  const gone = () => {
    if (socket === s) socket = null;
    failPending(new Error('daemon connection lost'));
  };
  s.on('close', gone);
  s.on('error', gone);
}

function tryConnect(timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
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
    s.setTimeout(timeoutMs, () => done(false));
  });
}

function daemonEntry(): string {
  // One layout from both src/ (tsx) and build/ (compiled): the package root
  // is one level up, and the built CLI always lives at <root>/build/cli.js.
  const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'build', 'cli.js');
  if (!fs.existsSync(entry)) {
    throw new Error('verdanze daemon build not found (build/cli.js). Run npm run build first.');
  }
  return entry;
}

function connectReal(): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(DAEMON_SOCKET_PATH);
    s.once('connect', () => {
      wireSocket(s);
      resolve();
    });
    s.once('error', reject);
  });
}

/**
 * Whether the attached socket still reaches the daemon. A socket to a daemon
 * that just died can look locally alive until its close event lands, so reuse
 * is verified with the daemon's own ping (side-effect free) instead of being
 * trusted. On failure the socket is dropped so the caller attaches afresh.
 */
async function pingAttached(): Promise<boolean> {
  if (!socket || socket.destroyed) return false;
  const id = nextId++;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('daemon ping timed out')), 1000);
      pending.set(id, {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      socket?.write(JSON.stringify({ id, method: 'ping' }) + '\n');
    });
    return true;
  } catch {
    pending.delete(id);
    socket?.destroy();
    socket = null;
    return false;
  }
}

/** Attach to the running daemon, spawning it (detached) when none answers. */
export async function ensureDaemon(): Promise<void> {
  if (closed) throw new Error('client shutting down');
  if (await pingAttached()) return;
  // A close during the ping must not reconnect: stay shut.
  if (closed) throw new Error('client shutting down');
  if (connecting) return connecting;
  connecting = (async () => {
    if (await tryConnect()) {
      await connectReal();
      return;
    }
    spawn(process.execPath, [daemonEntry(), 'daemon'], {
      detached: true,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: process.env,
    }).unref();
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (await tryConnect()) {
        await connectReal();
        return;
      }
      await sleep(150);
    }
    throw new Error('could not start or connect to the verdanze daemon');
  })();
  try {
    await connecting;
  } finally {
    connecting = null;
  }
  if (closed) {
    closeDaemonConnection();
    throw new Error('client shutting down');
  }
}

const REQUEST_TIMEOUT_MS = 240000;

export async function callDaemon(
  name: string,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  await ensureDaemon();
  const id = nextId++;
  return new Promise<CallToolResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      // A wedged daemon must not hang this client forever: drop the socket so
      // the next call attaches to a fresh daemon instead.
      pending.delete(id);
      reject(new Error(`daemon did not respond within ${REQUEST_TIMEOUT_MS / 1000}s`));
      socket?.destroy();
    }, REQUEST_TIMEOUT_MS);
    pending.set(id, {
      resolve: (r) => {
        clearTimeout(timer);
        resolve(r);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    socket?.write(
      JSON.stringify({ id, method: 'tools/call', params: { name, arguments: args } }) + '\n',
    );
  });
}

/** Disconnect from the daemon. It exits itself once its last client is gone. */
export function closeDaemonConnection(): void {
  closed = true;
  const s = socket;
  socket = null;
  failPending(new Error('client shutting down'));
  s?.destroy();
}
