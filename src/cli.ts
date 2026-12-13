#!/usr/bin/env node
/**
 * The `verdanze` command. With no subcommand it serves MCP over stdio, which
 * is what MCP clients run; the subcommands are for setting up by hand.
 * Each command is imported lazily so `--help` doesn't load the browser stack.
 */
// Before any command loads: browser/config.js reads its settings from the environment.
import './setup.js';
import { NODE_RANGE, VERSION } from './version.js';

const HELP = `verdanze ${VERSION}: an MCP server for exploring Tokopedia through your own logged-in browser.

Usage:
  verdanze            Start the MCP server over stdio (your MCP client runs this)
  verdanze install    Download the Camoucat browser now, instead of on first use
  verdanze login      Open a browser window and sign in to Tokopedia once
  verdanze doctor     Check your setup (add --login to also check the saved session)
  verdanze --help     Show this help
  verdanze --version  Print the version

Not installed globally? Run any command as: npx -y @farelra/verdanze <command>
With an MCP client running, ask your agent to log in instead: it uses the server's own window.`;

async function install(): Promise<void> {
  const { Camoucat, listInstalled } = await import('camoucat');
  const active = () => listInstalled().find((v) => v.isActive);
  const before = active();
  if (before) {
    console.log(
      `Camoucat ${before.version.version}-${before.version.build} is already installed:\n  ${before.path}`,
    );
    return;
  }
  // First launch downloads the pinned browser build (and prints progress).
  const browser = await Camoucat({ headless: 'virtual' });
  await browser.close();
  const after = active();
  if (!after) throw new Error('Camoucat reported no active build after install. Run `verdanze doctor`.');
  console.log(
    `\n✅ Camoucat installed:\n  ${after.path}\n\n` +
      'Next: add verdanze to your MCP client, then ask your agent to log in to Tokopedia.',
  );
}

async function run(cmd: string | undefined, args: string[]): Promise<void> {
  switch (cmd) {
    case undefined:
      // index.js starts the server on import, so configs that still point at
      // build/index.js directly keep working.
      await import('./index.js');
      return;
    case 'daemon':
      return (await import('./daemon.js')).runDaemon();
    case 'install':
      return install();
    case 'login':
      return (await import('./login.js')).login();
    case 'doctor': {
      const { runDoctor } = await import('./doctor.js');
      process.exitCode = await runDoctor({
        nodeRange: NODE_RANGE,
        checkLogin: args.includes('--login'),
      });
      return;
    }
    case 'help':
    case '-h':
    case '--help':
      console.log(HELP);
      return;
    case '-v':
    case '--version':
      console.log(VERSION);
      return;
    default:
      console.error(`Unknown command: ${cmd}\n\n${HELP}`);
      process.exitCode = 2;
  }
}

const [cmd, ...args] = process.argv.slice(2);
run(cmd, args).catch((err: unknown) => {
  console.error(`verdanze ${cmd}: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
