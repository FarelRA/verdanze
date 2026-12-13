#!/usr/bin/env node
import './setup.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { DEBUG } from './browser/config.js';
import { callDaemon, closeDaemonConnection, ensureDaemon } from './daemon-client.js';
import { registerAllTools } from './tools/register.js';
import { TOOLS } from './tools/shared.js';
import { VERSION } from './version.js';

function errorResult(err: unknown): { content: [{ type: 'text'; text: string }]; isError: true } {
  return {
    content: [
      {
        type: 'text',
        text: err instanceof Error ? `❌ Error: ${err.message}` : '❌ Unknown error occurred',
      },
    ],
    isError: true,
  };
}

async function main() {
  process.stdout.on('error', () => {});
  process.stderr.on('error', () => {});
  process.on('unhandledRejection', (err) => {
    process.stderr.write(`[verdanze] unhandled rejection: ${err}\n`);
  });
  registerAllTools();
  await ensureDaemon();

  const server = new McpServer({
    name: 'verdanze',
    version: VERSION,
  });

  // Thin client: every tool is served by the one daemon (see daemon.ts);
  // this process only forwards calls to it over the daemon socket.
  for (const def of TOOLS) {
    server.registerTool(
      def.name,
      {
        description: def.description,
        inputSchema: def.inputSchema,
        ...(def.outputSchema ? { outputSchema: def.outputSchema } : {}),
        annotations: def.annotations,
      },
      async (args) => {
        try {
          return await callDaemon(def.name, args as Record<string, unknown>);
        } catch (err) {
          // One attempt only: a dropped daemon loses this call, and the next
          // call attaches to a fresh daemon. Never replayed automatically,
          // so a write whose first attempt landed is never applied twice.
          return errorResult(err);
        }
      },
    );
  }

  await server.connect(new StdioServerTransport());

  if (DEBUG) {
    process.stderr.write('[verdanze] Server started via stdio (thin client, daemon attached)\n');
  }
}

let stopping = false;
const shutdown = (): void => {
  if (stopping) return;
  stopping = true;
  closeDaemonConnection();
  process.exit(0);
};
for (const event of ['SIGINT', 'SIGTERM'] as const) process.once(event, shutdown);
for (const event of ['end', 'close'] as const) process.stdin.once(event, shutdown);

main().catch((err) => {
  process.stderr.write(`[verdanze] Fatal error: ${err}\n`);
  process.exit(1);
});
