/**
 * `verdanze doctor`: check each thing a first run needs and print a fix for
 * whatever is missing. Everything except the opt-in login check is read-only and
 * never opens the browser.
 */
import fs from 'node:fs';
import path from 'node:path';
import { listInstalled } from 'camoucat';
import { PROFILE_DIR } from './browser/config.js';
import { closeContext, getContext, isLoggedIn } from './browser/context.js';
import { profileInUseMessage, profileLockHolder } from './profile-lock.js';

export type Status = 'ok' | 'warn' | 'fail' | 'skip';

export interface Check {
  label: string;
  status: Status;
  detail: string;
  fix?: string;
}

const MARK: Record<Status, string> = { ok: '✓', warn: '!', fail: '✗', skip: '-' };

/** `range` is package.json's engines.node, e.g. ">=18.0.0". Only the major matters. */
export function nodeCheck(version: string, range: string): Check {
  const min = Number(/\d+/.exec(range)?.[0] ?? 0);
  const major = Number(version.replace(/^v/, '').split('.')[0]);
  return major >= min
    ? { label: 'Node.js', status: 'ok', detail: `v${version} (needs ${range})` }
    : {
        label: 'Node.js',
        status: 'fail',
        detail: `v${version} is too old (needs ${range})`,
        fix: `Install Node.js ${min} or newer from https://nodejs.org`,
      };
}

/** The virtual display is an Xvfb server; without the binary every launch fails. */
export function xvfbCheck(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): Check {
  const label = 'Xvfb (virtual display)';
  if (platform !== 'linux') return { label, status: 'skip', detail: `not needed on ${platform}` };
  const found = (env.PATH ?? '').split(path.delimiter).some((dir) => {
    try {
      fs.accessSync(path.join(dir, 'Xvfb'), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  return found
    ? { label, status: 'ok', detail: 'found on PATH' }
    : {
        label,
        status: 'fail',
        detail: 'Xvfb not found on PATH; the browser cannot launch',
        fix: 'Install xvfb (`sudo pacman -S xvfb` on Arch, `sudo apt install xvfb` on Debian/Ubuntu)',
      };
}

function binaryCheck(): Check {
  const label = 'Camoucat';
  const installed = listInstalled();
  const active = installed.find((v) => v.isActive);
  if (active) {
    return {
      label,
      status: 'ok',
      detail: `${active.version.version}-${active.version.build} at ${active.path}`,
    };
  }
  return installed.length
    ? {
        label,
        status: 'fail',
        detail: 'a Camoucat build is downloaded but none is active',
        fix: 'Run `npx -y @farelra/verdanze install`',
      }
    : {
        label,
        status: 'fail',
        detail: 'browser not downloaded yet',
        fix: 'Run `npx -y @farelra/verdanze install` (otherwise the first tool call downloads it and may time out)',
      };
}

function profileChecks(): Check[] {
  if (!fs.existsSync(PROFILE_DIR)) {
    return [
      {
        label: 'Profile',
        status: 'warn',
        detail: `${PROFILE_DIR} does not exist yet`,
        fix: 'It is created when you first sign in: quit the MCP client and run `npx -y @farelra/verdanze login` in a terminal',
      },
    ];
  }
  const holder = profileLockHolder(PROFILE_DIR);
  return [
    { label: 'Profile', status: 'ok', detail: PROFILE_DIR },
    holder
      ? {
          label: 'Profile lock',
          // Normal while an MCP client runs the server; only the terminal login
          // and `doctor --login` need it free.
          status: 'warn',
          detail: `in use by pid ${holder.pid}`,
          fix: profileInUseMessage(PROFILE_DIR, holder),
        }
      : { label: 'Profile lock', status: 'ok', detail: 'not in use' },
  ];
}

async function loginCheck(enabled: boolean, earlier: Check[]): Promise<Check> {
  const label = 'Tokopedia login';
  if (!enabled) {
    return {
      label,
      status: 'skip',
      detail:
        'run `verdanze doctor --login` to check (opens the browser on the virtual display for a moment)',
    };
  }
  const blocker = earlier.find((c) => c.status === 'fail');
  if (blocker) return { label, status: 'skip', detail: `needs ${blocker.label} fixed first` };
  if (profileLockHolder(PROFILE_DIR)) {
    return { label, status: 'skip', detail: 'the profile is in use by another process' };
  }
  try {
    // Virtual display is fine here: this only reads the saved cookies, never loads Tokopedia.
    await getContext();
    return (await isLoggedIn())
      ? { label, status: 'ok', detail: 'signed in' }
      : {
          label,
          status: 'fail',
          detail: 'not signed in',
          fix: 'Run `npx -y @farelra/verdanze login` in a terminal',
        };
  } catch (err) {
    return {
      label,
      status: 'fail',
      detail: `could not verify sign-in: ${err instanceof Error ? err.message : String(err)}`,
      fix: 'Fix the Camoucat check above, then run `verdanze doctor --login` again',
    };
  } finally {
    await closeContext().catch(() => {});
  }
}

export function formatReport(checks: Check[]): string {
  const width = Math.max(...checks.map((c) => c.label.length));
  const lines = checks.flatMap((c) => {
    const [first, ...more] = c.detail.split('\n');
    return [
      `${MARK[c.status]} ${c.label.padEnd(width)}  ${first}`,
      ...more.map((l) => `  ${' '.repeat(width)}  ${l}`),
      ...(c.fix ?? '')
        .split('\n')
        .filter(Boolean)
        .map((l) => `    ${l}`),
    ];
  });
  const failed = checks.filter((c) => c.status === 'fail').length;
  lines.push('', failed ? `${failed} problem(s) found.` : 'No problems found.');
  return lines.join('\n');
}

export async function runDoctor(opts: { nodeRange: string; checkLogin: boolean }): Promise<number> {
  const checks = [
    nodeCheck(process.versions.node, opts.nodeRange),
    binaryCheck(),
    xvfbCheck(process.platform, process.env),
    ...profileChecks(),
  ];
  checks.push(await loginCheck(opts.checkLogin, checks));
  console.log(formatReport(checks));
  return checks.some((c) => c.status === 'fail') ? 1 : 0;
}
