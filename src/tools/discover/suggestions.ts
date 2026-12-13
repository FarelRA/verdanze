import { VerdanzeAPIError, collectedJson, gqlEntry, verdanzeCaptureAll, verdanzeUrl } from '../../api/client.js';
import type { CollectedResponse } from '../../browser/capture.js';

const SUGGEST_API = 'UniverseSuggestionUnifyQuery';
const SEARCH_INPUT = 'input[placeholder*="Cari" i]';

export interface SuggestionItem {
  title?: { text?: string | null } | null;
}

export interface UniverseSuggestionPayload {
  data?: {
    universe_suggestion_unify?: { data?: SuggestionItem[] | null } | null;
  };
}

/** Distinct, non-blank phrases in Tokopedia’s order. */
const phrases = (raw: Array<string | null | undefined>): string[] => [
  ...new Set(raw.map((s) => s?.trim()).filter((s): s is string => Boolean(s))),
];

export const hintKeywords = (p: UniverseSuggestionPayload): string[] =>
  phrases((p.data?.universe_suggestion_unify?.data ?? []).map((i) => i?.title?.text));

/** The suggestion response fired for the whole typed query, not a keystroke prefix. */
export function hintFor(
  collected: CollectedResponse[],
  query: string,
): CollectedResponse | undefined {
  return collected.find(
    (c) => c.url.includes(SUGGEST_API) && c.postData.includes(query),
  );
}

export function formatSuggestions(title: string, list: string[]): string {
  return [
    title,
    '',
    ...list.map((s, i) => `${i + 1}. ${s}`),
    '',
    '💡 Pass one to search_products.',
  ].join('\n');
}

export async function autocomplete(query: string): Promise<string[]> {
  // The suggestion endpoint only fires while someone types into the search
  // box, so type the query there and keep the response for all of it.
  const payload = await verdanzeCaptureAll(verdanzeUrl('/'), {
    apiMatches: [SUGGEST_API],
    interact: async (page, got) => {
      await page.waitForSelector(SEARCH_INPUT, { timeout: 30000 });
      await page.focus(SEARCH_INPUT);
      await page.keyboard.type(query, { delay: 120 });
      return collectedJson<unknown>(got, (c) => !!hintFor([c], query), {
        timeoutMs: 15000,
        orThrow: new VerdanzeAPIError(`Tokopedia returned no suggestions for "${query}". Try again.`),
      });
    },
  });
  return hintKeywords(gqlEntry<UniverseSuggestionPayload>(payload));
}

export async function trending(): Promise<string[]> {
  // Typing then clearing the search box fires the initial-state endpoint,
  // whose `popular_related` items are the trending searches. Recent-search
  // items in the same payload are the signed-in user’s own history and are
  // deliberately excluded.
  const payload = await verdanzeCaptureAll(verdanzeUrl('/'), {
    apiMatches: ['UniverseInitialStateUnifyQuery'],
    interact: async (page, got) => {
      await page.waitForSelector(SEARCH_INPUT, { timeout: 30000 });
      await page.focus(SEARCH_INPUT);
      await page.keyboard.type('a', { delay: 140 });
      await page.waitForTimeout(2500);
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Backspace');
      return collectedJson<unknown>(got, 'UniverseInitialStateUnifyQuery', {
        timeoutMs: 15000,
        orThrow: new VerdanzeAPIError('Tokopedia returned no trending searches. Try again.'),
      });
    },
  });
  const items =
    gqlEntry<any>(payload)?.data?.universe_initial_state_unify?.data ?? [];
  const list = phrases(
    items
      .filter((i: any) => i?.feature_id === 'popular_related')
      .map((i: any) => i?.title?.text),
  );
  if (!list.length) throw new VerdanzeAPIError('Tokopedia returned no trending searches. Try again.');
  return list;
}
