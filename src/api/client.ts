import { captureAll, captureJson, waitForCollected } from '../browser/capture.js';
import type { CaptureOptions, CollectedResponse, CollectOptions } from '../browser/capture.js';
import { BASE_URL } from '../browser/config.js';
import { isLoggedIn } from '../browser/context.js';

type CaptureFn = (pageUrl: string, opts: CaptureOptions) => Promise<unknown>;
type LoginCheckFn = () => Promise<boolean>;

/** Tokopedia's anti-bot rejection code when one is issued as a numeric error. */
const ANTIBOT_ERROR = 90309999;

export class VerdanzeAPIError extends Error {
  override name = 'VerdanzeAPIError';
}

export class VerdanzeAuthRequiredError extends VerdanzeAPIError {
  override name = 'VerdanzeAuthRequiredError';
  constructor() {
    super(
      'Tokopedia needs a signed-in session. Quit the MCP client and run ' +
        '`npx -y @farelra/verdanze login` in a terminal to sign in, then retry.',
    );
  }
}

// Addressed to the person, not the agent: only they can solve a captcha, and an
// agent told to "call login" does so at once without anything being solved.
const SOLVE_CAPTCHA_HINT =
  'Ask the user to run `npx -y @farelra/verdanze login` in a terminal and solve it there. ' +
  'When they say it is done, retry the call.';

/**
 * Tokopedia GraphQL responses arrive as one object or a batched array with one
 * entry per operation. `gqlEntry` unwraps the entry a capture matched.
 */
export function gqlEntry<T = Record<string, unknown>>(json: unknown): T {
  const entry = Array.isArray(json) ? json[0] : json;
  return (entry ?? {}) as T;
}

interface GqlErrorEntry {
  errors?: Array<{ message?: string }>;
  error?: number | null;
  error_msg?: string;
}

function errorMessages(json: unknown): string[] {
  const entries = (Array.isArray(json) ? json : [json]) as GqlErrorEntry[];
  const messages: string[] = [];
  for (const e of entries) {
    if (!e || typeof e !== 'object') continue;
    for (const err of e.errors ?? []) {
      if (err?.message) messages.push(err.message);
    }
    if (typeof e.error === 'number' && e.error) {
      messages.push(`error ${e.error}${e.error_msg ? `: ${e.error_msg}` : ''}`);
    }
  }
  return messages;
}

function isBlockedJson(json: unknown): boolean {
  const entries = (Array.isArray(json) ? json : [json]) as GqlErrorEntry[];
  if (entries.some((e) => e?.error === ANTIBOT_ERROR)) return true;
  return errorMessages(json).some((m) => /captcha|too many requests|access denied|blocked/i.test(m));
}

export async function checkVerdanzeJson(
  json: unknown,
  apiMatch: string,
  checkLogin: LoginCheckFn = isLoggedIn,
): Promise<void> {
  const messages = errorMessages(json);
  const blocked = isBlockedJson(json);
  if (!messages.length && !blocked) return;
  if (blocked) {
    // Signed out, the gate wants a login. Signed in, it wants a captcha solved,
    // and telling that user to "log in" sends them in a circle.
    if (!(await checkLogin())) throw new VerdanzeAuthRequiredError();
    throw new VerdanzeAPIError(
      `Tokopedia's anti-bot check wants a captcha solved (${apiMatch}). ${SOLVE_CAPTCHA_HINT}`,
    );
  }
  throw new VerdanzeAPIError(`Tokopedia API error for ${apiMatch}: ${messages.join('; ')}`);
}

interface VerdanzeCaptureOptions {
  timeoutMs?: number;
  capture?: CaptureFn;
  /** Injectable for tests, and for the reads Tokopedia serves anonymously. */
  checkLogin?: LoginCheckFn;
}

/**
 * Load a Tokopedia page and capture the JSON that its own app fetches,
 * the only way to obtain data past the per-request anti-fraud signature
 * (a hand-rolled fetch lacks the headers the page app attaches).
 * One attempt: the signed-out case fails fast on the cookie check, and a
 * capture that times out says so instead of guessing at a cause.
 *
 * @param pageUrl   the Tokopedia page to load (its app fires the API call)
 * @param apiMatch  substring identifying the target GraphQL response
 */
export async function verdanzeCapture<T>(
  pageUrl: string,
  apiMatch: string,
  { timeoutMs = 60000, capture = captureJson, checkLogin = isLoggedIn }: VerdanzeCaptureOptions = {},
): Promise<T> {
  await requireLogin(checkLogin);
  try {
    const json = (await capture(pageUrl, { apiMatch, timeoutMs })) as T;
    await checkVerdanzeJson(json, apiMatch, checkLogin);
    return json;
  } catch (e) {
    if (e instanceof VerdanzeAPIError) throw e;
    const msg = e instanceof Error ? e.message : String(e);
    throw new VerdanzeAPIError(`Browser error loading ${apiMatch}: ${msg}`);
  }
}

/**
 * captureAll for tools that drive the page: fails fast when signed out, and
 * reports an anti-bot rejection in anything collected instead of letting the
 * caller mistake a blocked response for an empty one. Resolves to what
 * `interact` returned.
 */
export async function verdanzeCaptureAll<T>(pageUrl: string, opts: CollectOptions<T>): Promise<T> {
  await requireLogin();
  const refuseBlocked = async (collected: CollectedResponse[]): Promise<void> => {
    for (const c of collected) {
      if (isBlockedJson(c.json)) {
        await checkVerdanzeJson(c.json, opts.apiMatches.find((m) => c.url.includes(m)) ?? c.url);
      }
    }
  };
  const { value, collected } = await captureAll(pageUrl, {
    ...opts,
    interact: async (page, got) => {
      try {
        return await opts.interact(page, got);
      } catch (e) {
        // A block explains the failure better than whatever it made go missing.
        await refuseBlocked(got);
        throw e;
      }
    },
  });
  await refuseBlocked(collected);
  return value;
}

/**
 * The first collected response that `match` picks (a URL substring, or a test),
 * error-checked like verdanzeCapture's. Waits up to `timeoutMs` for it. If the
 * page never fired it, throws `orThrow` when given and resolves to undefined
 * otherwise.
 */
export async function collectedJson<T>(
  collected: CollectedResponse[],
  match: string | ((c: CollectedResponse) => boolean),
  opts: { timeoutMs?: number; orThrow: Error },
): Promise<T>;
export async function collectedJson<T>(
  collected: CollectedResponse[],
  match: string | ((c: CollectedResponse) => boolean),
  opts?: { timeoutMs?: number },
): Promise<T | undefined>;
export async function collectedJson<T>(
  collected: CollectedResponse[],
  match: string | ((c: CollectedResponse) => boolean),
  { timeoutMs = 0, orThrow }: { timeoutMs?: number; orThrow?: Error } = {},
): Promise<T | undefined> {
  const picks = typeof match === 'string' ? (c: CollectedResponse) => c.url.includes(match) : match;
  await waitForCollected(collected, (c) => c.some(picks), timeoutMs);
  const hit = collected.find(picks);
  if (!hit) {
    if (orThrow) throw orThrow;
    return undefined;
  }
  await checkVerdanzeJson(hit.json, typeof match === 'string' ? match : new URL(hit.url).pathname);
  return hit.json as T;
}

/** Build an absolute Tokopedia URL from a path. */
export function verdanzeUrl(pathAndQuery: string): string {
  return `${BASE_URL}${pathAndQuery.startsWith('/') ? '' : '/'}${pathAndQuery}`;
}

export async function requireLogin(checkLogin: LoginCheckFn = isLoggedIn): Promise<void> {
  if (!(await checkLogin())) throw new VerdanzeAuthRequiredError();
}
