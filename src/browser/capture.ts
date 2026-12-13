import type { Page, Response } from 'playwright-core';
import { debug } from './config.js';
import { getContext, trackActivity } from './context.js';

async function newTab(): Promise<Page> {
  return (await getContext()).newPage();
}

async function closeTab(page: Page): Promise<void> {
  await page.close().catch(() => {});
}

export interface CaptureOptions {
  apiMatch: string;
  timeoutMs?: number;
}

/**
 * Navigate to `pageUrl` and return the JSON body of the first `/api/v4/*`
 * response whose URL contains `apiMatch`, i.e. the request Tokopedia's own app
 * fires (carrying the valid anti-fraud signature). Returns the raw parsed JSON;
 * callers inspect its `error` field.
 */
export async function captureJson<T>(pageUrl: string, opts: CaptureOptions): Promise<T> {
  // 60s default: some Tokopedia pages fire their data request late, and a
  // shorter budget would mistake a slow-but-healthy page for a failure.
  const timeoutMs = opts.timeoutMs ?? 60000;
  return trackActivity(async () => {
    const page = await newTab();
    try {
      // The body is read inside the predicate so an unreadable match is skipped
      // rather than fatal: a page that redirects (e.g. /<username> → shop page)
      // fires the call twice, and the first body is gone once it navigates away.
      let json: T | undefined;
      const matched = page.waitForResponse(
        async (r: Response) => {
          if (!/(\/api\/v\d+\/|\/graphql\/)/.test(r.url()) || !r.url().includes(opts.apiMatch)) return false;
          try {
            json = (await r.json()) as T;
            return true;
          } catch {
            debug(`Unreadable ${opts.apiMatch} response; waiting for the next one`);
            return false;
          }
        },
        { timeout: timeoutMs },
      );
      // If goto throws, nothing awaits `matched`; unhandled, its later timeout
      // would take the whole server down.
      matched.catch(() => {});

      await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });

      await matched;
      return json as T;
    } finally {
      await closeTab(page);
    }
  });
}

export interface CollectedResponse {
  url: string;
  /** The request body, for telling apart calls to one endpoint (e.g. cart/update actions). */
  postData: string;
  json: unknown;
}

export interface CollectOptions<T> {
  apiMatches: string[];
  /**
   * Scroll the page until `done` is satisfied or `timeoutMs` passes, for data
   * Tokopedia fetches as it scrolls into view. Without `scrollPx` it only waits.
   */
  until?: {
    done: (collected: CollectedResponse[]) => boolean;
    timeoutMs: number;
    scrollPx?: number;
    /** Time between scrolls (default 500ms). */
    intervalMs?: number;
  };
  /**
   * Runs after navigation (and `until`), on this task's own tab, while responses
   * keep being collected: it reads them, clicks Tokopedia's own buttons, and
   * returns the call's result. `collected` fills in live.
   */
  interact: (page: Page, collected: CollectedResponse[]) => Promise<T>;
  timeoutMs?: number;
}

/**
 * Navigate to `pageUrl` and collect every matching API response fired while the
 * page loads and is driven, for data Tokopedia only fetches on scroll or click
 * (reviews, flash-sale batches, per-variant stock), which a single captureJson
 * can't reach. Resolves to what `interact` returned and everything collected.
 *
 * Matches any `/api/vN/` path, not just v4: reviews still live on /api/v2.
 */
export async function captureAll<T>(
  pageUrl: string,
  opts: CollectOptions<T>,
): Promise<{ value: T; collected: CollectedResponse[] }> {
  const timeoutMs = opts.timeoutMs ?? 60000;
  return trackActivity(async () => {
    const page = await newTab();
    const collected: CollectedResponse[] = [];
    const pending: Promise<void>[] = [];

    const onResponse = (r: Response): void => {
      const url = r.url();
      if (!/(\/api\/v\d+\/|\/graphql\/)/.test(url) || !opts.apiMatches.some((m) => url.includes(m))) return;
      const postData = r.request().postData() ?? '';
      pending.push(
        r
          .json()
          .then((json: unknown) => {
            collected.push({ url, postData, json });
          })
          .catch(() => debug(`Unparsable response from ${url}`)),
      );
    };

    page.on('response', onResponse);
    try {
      await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      const { until } = opts;
      if (until) {
        const px = until.scrollPx;
        await pollUntil(() => until.done(collected), {
          timeoutMs: until.timeoutMs,
          intervalMs: until.intervalMs,
          onTick:
            px === undefined
              ? undefined
              : async () => {
                  // Wheel events scroll whatever is under the pointer, so keep it over the page.
                  await page.mouse.move(683, 400);
                  await page.mouse.wheel(0, px);
                },
        });
      }
      const value = await opts.interact(page, collected);
      await Promise.all(pending);
      return { value, collected };
    } finally {
      page.off('response', onResponse);
      await closeTab(page);
    }
  });
}

/**
 * Call `check` every `intervalMs` until it holds or `timeoutMs` passes.
 * Resolves to whether it held; `onTick` runs between checks (to keep
 * scrolling, or to report progress).
 */
export async function pollUntil(
  check: () => boolean | Promise<boolean>,
  opts: {
    timeoutMs: number;
    intervalMs?: number;
    onTick?: (elapsedMs: number) => void | Promise<void>;
  },
): Promise<boolean> {
  const start = Date.now();
  for (;;) {
    if (await check()) return true;
    const elapsed = Date.now() - start;
    if (elapsed >= opts.timeoutMs) return false;
    await opts.onTick?.(elapsed);
    const wait = Math.min(opts.intervalMs ?? 500, opts.timeoutMs - elapsed);
    await new Promise((r) => setTimeout(r, wait));
  }
  return false;
}

export const waitForCollected = (
  collected: CollectedResponse[],
  done: (c: CollectedResponse[]) => boolean,
  timeoutMs: number,
  tick?: () => Promise<void>,
): Promise<boolean> => pollUntil(() => done(collected), { timeoutMs, onTick: tick });
