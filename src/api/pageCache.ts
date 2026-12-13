import type { Page } from 'playwright-core';

/**
 * Runs in the page. Finds the embedded `window.__cache` assignment in a
 * script tag and brace-parses its object, skipping string contents so
 * braces inside strings do not end the walk early. Top-level on purpose:
 * tsx wraps nested named functions in a helper the page does not have.
 */
function extractCacheFromScripts(): Record<string, unknown> | null {
  const scripts = Array.from(document.querySelectorAll('script')).map((s) => s.textContent || '');
  let best: Record<string, unknown> | null = null;
  for (const txt of scripts) {
    const start = txt.indexOf('__cache');
    if (start < 0) continue;
    const open = txt.indexOf('{', start);
    if (open < 0) continue;
    let depth = 0;
    let end = -1;
    for (let i = open; i < txt.length; i++) {
      const ch = txt[i];
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) { end = i; break; }
      } else if (ch === '"' || ch === "'") {
        const quote = ch;
        i++;
        while (i < txt.length && txt[i] !== quote) {
          if (txt[i] === '\\') i++;
          i++;
        }
      }
    }
    if (end < 0) continue;
    try {
      const parsed = JSON.parse(txt.slice(open, end + 1)) as Record<string, unknown>;
      if (!best || Object.keys(parsed).length > Object.keys(best).length) best = parsed;
    } catch {
      // Not the cache script; keep looking.
    }
  }
  return best;
}

/** The page’s dehydrated Apollo cache object, or null when the page carries none. */
export function loadPageCache(page: Page): Promise<Record<string, unknown> | null> {
  return page.evaluate(extractCacheFromScripts) as Promise<Record<string, unknown> | null>;
}
