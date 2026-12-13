/**
 * One-time Tokopedia login from a terminal: `verdanze login`.
 *
 * Opens a visible browser window bound to the persistent profile, lets you sign
 * in by hand (password, OTP, whatever Tokopedia asks), then saves the session so the
 * MCP server can reuse it. Run once; re-run only if the session expires. Quit any
 * MCP client first: it holds the profile lock, and this is the only interactive
 * sign-in path (the server browser runs on a virtual display).
 */
import readline from 'node:readline';
import { BASE_URL, PROFILE_DIR } from './browser/config.js';
import { closeContext, getInteractiveContext, isLoggedIn } from './browser/context.js';
import { profileInUseMessage, profileLockHolder } from './profile-lock.js';

function prompt(question: string): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) =>
    rl.question(question, () => {
      rl.close();
      resolve();
    }),
  );
}

export async function login(): Promise<void> {
  console.log('\n🛒 verdanze login\n');
  console.log(`Profile directory: ${PROFILE_DIR}`);

  const holder = profileLockHolder(PROFILE_DIR);
  if (holder) {
    console.error(`\n${profileInUseMessage(PROFILE_DIR, holder)}\n`);
    process.exitCode = 1;
    return;
  }

  console.log('Opening a browser window…\n');
  try {
    // The one interactive sign-in path: a visible window.
    const ctx = await getInteractiveContext();
    const page = ctx.pages().find((p) => !p.isClosed()) ?? (await ctx.newPage());

    await page.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded', timeout: 60000 });

    if (await isLoggedIn()) {
      console.log('✅ This profile is already logged in. Nothing to do.\n');
      return;
    }

    console.log('👉 In the browser window: log into your Tokopedia account.');
    console.log('   Complete any OTP / captcha Tokopedia shows.');
    await prompt('\nWhen you see your account is logged in, press Enter here to save… ');

    if (await isLoggedIn()) {
      console.log('\n✅ Login detected and saved. You can close this and start the MCP server.\n');
    } else {
      console.log(
        '\n⚠️  Could not detect a logged-in session (no login cookie yet).\n' +
          '   If you did log in, the session is still saved to the profile, so try the server anyway.\n' +
          '   Otherwise run `verdanze login` again.\n',
      );
    }
  } finally {
    await closeContext().catch(() => {});
  }
}
