import type { Page, Response } from 'playwright-core';
import { debug } from './config.js';

/** A button label to match: a case-insensitive regex source, or what `exactly` returns. */
export type ButtonPattern = string | { source: string; flags: string };

/**
 * A pattern for any of `labels`, whole and with its case: option labels come
 * from the listing, and "m" and "M" can be two different options.
 */
export const exactly = (...labels: string[]): ButtonPattern => ({
  source: labels.map((l) => `^${l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`).join('|'),
  flags: '',
});

const regexOf = (p: ButtonPattern): { source: string; flags: string } =>
  typeof p === 'string' ? { source: p, flags: 'i' } : p;

/**
 * Runs in the page. Finds the first <button> whose aria-label or text matches
 * and, when asked, clicks it unless it is disabled. Top-level on purpose: tsx
 * wraps nested named functions in a `__name` helper the page doesn't have.
 */
function matchButton({
  source,
  flags,
  click,
}: {
  source: string;
  flags: string;
  click: boolean;
}): boolean {
  const re = new RegExp(source, flags);
  const button = Array.from(document.querySelectorAll('button')).find(
    (b) =>
      re.test((b.getAttribute('aria-label') ?? '').trim()) || re.test((b.textContent ?? '').trim()),
  );
  if (!button) return false;
  if (!click) return true;
  if (button.disabled || button.getAttribute('aria-disabled') === 'true') return false;
  button.click();
  return true;
}

export function clickButton(page: Page, pattern: ButtonPattern): Promise<boolean> {
  return page.evaluate(matchButton, { ...regexOf(pattern), click: true });
}

/**
 * Runs in the page. Like matchButton, but over links and tab roles in
 * addition to buttons: Tokopedia’s shop tabs and sort controls are
 * anchors, not buttons. Top-level on purpose, same serialization rule.
 */
function matchTextElement({ source, flags }: { source: string; flags: string }): boolean {
  const re = new RegExp(source, flags);
  const el = Array.from(document.querySelectorAll('a, button, [role="tab"], [role="button"]')).find(
    (b) =>
      re.test((b.getAttribute('aria-label') ?? '').trim()) || re.test((b.textContent ?? '').trim()),
  ) as HTMLElement | undefined;
  if (!el || (el as HTMLButtonElement).disabled) return false;
  el.click();
  return true;
}

/** Click the first link/tab/button whose label matches, for tab-style controls. */
export function clickTextElement(page: Page, pattern: ButtonPattern): Promise<boolean> {
  return page.evaluate(matchTextElement, regexOf(pattern));
}

/** Whether a matching button rendered in time; payloads land before React paints. */
export function waitForButton(
  page: Page,
  pattern: ButtonPattern,
  timeoutMs = 30000,
): Promise<boolean> {
  return page
    .waitForFunction(matchButton, { ...regexOf(pattern), click: false }, { timeout: timeoutMs })
    .then(
      () => true,
      () => false,
    );
}

/**
 * Click a button and wait for the `apiMatch` request it fires. A rendered button
 * can predate React's click handler, and such a click is silently dropped, so a
 * second attempt is made when nothing fires.
 *
 * Resolves to the response, `null` if none fired, or `undefined` if there was no
 * enabled button to click.
 */
export async function clickForResponse(
  page: Page,
  pattern: ButtonPattern,
  apiMatch: string,
  timeoutMs: number,
  attempts = 2,
): Promise<Response | null | undefined> {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const fired = page
      .waitForResponse((r: Response) => r.url().includes(apiMatch), { timeout: timeoutMs })
      .catch(() => null);
    if (!(await clickButton(page, pattern))) return undefined;
    const response = await fired;
    if (response) return response;
    debug(`No ${apiMatch} response to clicking ${regexOf(pattern).source} (attempt ${attempt})`);
  }
  return null;
}
