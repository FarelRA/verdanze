import { Camoucat } from 'camoucat';
import type { BrowserContext } from 'playwright-core';
import { envMs } from '../utils/env.js';
import { BASE_URL, camoOptions, debug, LOCALE, PROFILE_DIR, TIMEZONE } from './config.js';
import { idleTimer } from './idle.js';

// Context singleton
//
// Tokopedia gates product data behind per-request anti-fraud signatures that only
// its own SDK, running in a non-detected browser, can mint. So we drive
// Camoucat (a fingerprint-patched Firefox) against a persistent profile the
// user logs into once, in a terminal (`verdanze login`). We never
// hand-craft the signed request. Instead we navigate to the relevant page and
// intercept the response Tokopedia's app fires (see captureJson).

async function createContext(): Promise<BrowserContext> {
  debug(
    `Launching Camoucat (virtual display, locale=${LOCALE}, tz=${TIMEZONE}) ` +
      `with profile: ${PROFILE_DIR}`,
  );
  return Camoucat(camoOptions('virtual'));
}

/** The visible-window twin of createContext, for interactive sign-in only. */
async function createInteractiveContext(): Promise<BrowserContext> {
  debug(
    `Launching Camoucat (visible window, locale=${LOCALE}, tz=${TIMEZONE}) ` +
      `with profile: ${PROFILE_DIR}`,
  );
  return Camoucat(camoOptions(false));
}

function launchOnce(create: () => Promise<BrowserContext>): Promise<BrowserContext> {
  // Forget a failed launch (profile locked by a terminal login, binary download failed)
  // and a closed window, so the next call relaunches instead of replaying the
  // same error until the server restarts.
  const launch = create().then(
    (ctx) => ctx.on('close', forget),
    (err: unknown) => {
      forget();
      throw err;
    },
  );
  function forget(): void {
    if (contextPromise === launch) {
      contextPromise = null;
      pinned = false;
    }
  }
  contextPromise = launch;
  return launch;
}

export async function getContext(): Promise<BrowserContext> {
  await closing;
  return contextPromise ?? launchOnce(createContext);
}

/**
 * The visible-window context for interactive sign-in (`verdanze login` in a
 * terminal, the one path that needs a human at a window). Pinned open against
 * the idle close until closeContext() is called.
 */
export async function getInteractiveContext(): Promise<BrowserContext> {
  await closing;
  pinned = true;
  return contextPromise ?? launchOnce(createInteractiveContext);
}

export const hasContext = (): boolean => contextPromise !== null;

// Tabs + interception
//
// One session (one BrowserContext, one window, one profile) for the whole
// server process. Each task creates its own tab in that session, uses it, and
// closes it: no tab pool, no queue, no waiting. Concurrent calls run in
// parallel tabs, and the browser itself is launched once, not per task. Two
// primitives cover every tool: captureJson for the one response a page load
// fires, and captureAll for pages that have to be scrolled or clicked.

export function isLoggedIn(): Promise<boolean> {
  return trackActivity(async () => {
    const ctx = await getContext();
    const cookies = await ctx.cookies(BASE_URL);
    // _UUID_CAS_ is set only once sign-in completes, and persists. Verified
    // empirically: absent from a fresh anonymous session on both the home
    // page and the login page, present in the signed-in profile.
    return cookies.some((c) => c.name === '_UUID_CAS_' && c.value.length > 4);
  });
}

/**
 * Resolves once this close and any close still running are done,
 * so a second caller never returns ahead of the first.
 */
export function closeContext(): Promise<void> {
  const launched = contextPromise;
  // Cleared before the first await, so a call arriving mid-close waits for the
  // close and relaunches instead of picking up a context that is going away.
  contextPromise = null;
  pinned = false;
  const earlier = closing;
  const closed = (async () => {
    try {
      await (await launched)?.close();
    } finally {
      await earlier;
    }
  })();
  closing = closed.catch(() => {});
  return closed;
}

let contextPromise: Promise<BrowserContext> | null = null;

// A close in progress. The profile directory is locked until it finishes, so a
// relaunch has to wait for it.
let closing: Promise<unknown> = Promise.resolve();

// An interactive sign-in owns its window (see getInteractiveContext); the idle close leaves it alone.
let pinned = false;

// Five minutes unless VERDANZE_BROWSER_IDLE_MS says otherwise; 0 means never.
const IDLE_MS = envMs(process.env.VERDANZE_BROWSER_IDLE_MS, 5 * 60 * 1000);

export const trackActivity = idleTimer(IDLE_MS, () => {
  if (pinned || !contextPromise) return;
  debug(`Browser idle for ${IDLE_MS}ms; closing it until the next call`);
  void closeContext().catch(() => {});
});
