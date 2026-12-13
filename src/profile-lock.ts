/**
 * Firefox allows one process per profile. It marks a profile in use with a
 * `lock` symlink whose target is "<host>:+<pid>". Reading it tells
 * us who holds the profile before a launch fails with Firefox's own error.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface LockHolder {
  host: string;
  pid: number;
}

/** Parse a lock target ("<host>:+<pid>"; the host may be a name or an IP). */
export function parseLockTarget(target: string): LockHolder | null {
  const i = target.lastIndexOf(':');
  const pid = Number(target.slice(i + 1).replace(/^\+/, ''));
  if (i <= 0 || !Number.isInteger(pid) || pid <= 0) return null;
  return { host: target.slice(0, i), pid };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * The live process on this machine holding `profileDir`, or null if it's free.
 * A lock left behind by a crash (dead pid) counts as free: Firefox takes it over.
 */
// ponytail: POSIX only. Windows Firefox locks an open `.parentlock` file that
// can't name its holder, so this returns null there and the raw launch error
// shows instead.
export function profileLockHolder(profileDir: string): LockHolder | null {
  let target: string;
  try {
    target = fs.readlinkSync(path.join(profileDir, 'lock'));
  } catch {
    return null;
  }
  const holder = parseLockTarget(target);
  // No host comparison: Firefox records an IP here, not the hostname. A live
  // pid on this machine is what proves the lock is held.
  return holder && isAlive(holder.pid) ? holder : null;
}

export function profileInUseMessage(profileDir: string, holder: LockHolder): string {
  return (
    `The Tokopedia browser profile is already in use by another process (pid ${holder.pid}):\n` +
    `  ${profileDir}\n` +
    'Only one process can use it at a time. It is usually verdanze running inside an MCP client.\n' +
    'Quit that client, or sign in from the terminal/process that holds it, and try again.'
  );
}
