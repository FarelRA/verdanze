import { z } from 'zod';
import { DOMAIN, PROFILE_DIR } from '../browser/config.js';
import { hasContext, isLoggedIn } from '../browser/context.js';
import { profileInUseMessage, profileLockHolder } from '../profile-lock.js';
import type { LockHolder } from '../profile-lock.js';
import { defineTool } from './shared.js';

/**
 * When the browser can't start because another process holds the profile, say
 * so plainly instead of surfacing the browser's launch error. Only a failed launch
 * is explained this way: once our own browser is up it holds the profile itself,
 * and any other error would be blamed on that.
 */
export async function explainProfileInUse<T>(
  fn: () => Promise<T>,
  browserUp: () => boolean = hasContext,
  lockHolder: () => LockHolder | null = () => profileLockHolder(PROFILE_DIR),
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const holder = browserUp() ? null : lockHolder();
    if (holder) return `🔒 ${profileInUseMessage(PROFILE_DIR, holder)}` as T;
    throw err;
  }
}

const NOT_LOGGED_IN_HINT =
  'Quit the MCP client and run `npx -y @farelra/verdanze login` in a terminal: ' +
  "it opens Tokopedia's sign-in page in a visible browser window and saves the session " +
  'to the profile this server reads.';

export function registerStatusTools(): void {
  defineTool(
    'check_login_status',
    {
      description:
        'Check whether the saved browser session is signed in to Tokopedia. It reads the session cookie and loads ' +
        'no Tokopedia page, so it is the quickest way to confirm setup. If it reports signed out, run `verdanze login` in a terminal.',
      inputSchema: {},
      outputSchema: { loggedIn: z.boolean(), domain: z.string() },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    () =>
      explainProfileInUse(async () => {
        const loggedIn = await isLoggedIn();
        return loggedIn
          ? {
              text: `✅ Logged in to ${DOMAIN}. All tools are ready.`,
              data: { loggedIn: true, domain: DOMAIN },
            }
          : {
              text: `🔒 Not logged in to ${DOMAIN}. Account tools need a signed-in session.\n\n${NOT_LOGGED_IN_HINT}`,
              data: { loggedIn: false, domain: DOMAIN },
            };
      }),
  );
}
