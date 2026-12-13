import {
  VerdanzeAPIError,
  collectedJson,
  gqlEntry,
  verdanzeCaptureAll,
  verdanzeUrl,
} from '../../api/client.js';
import type { CollectedResponse } from '../../browser/capture.js';
import { formatResults, resultData } from '../search/format.js';
import type { ProductIds } from '../shared.js';
import { recommendResult } from './categories.js';
import type { SearchResult } from '../../api/types/search.js';

/** The product page recommendation feeds, identified by widget title. */
export function pdpWidgets(payload: unknown): Array<{ title: string; items: SearchResult[] }> {
  const entry = gqlEntry<any>(payload);
  const widgets = entry?.data?.productRecommendationWidget?.data ?? [];
  return (Array.isArray(widgets) ? widgets : []).flatMap((w: any) => {
    const items = (w?.recommendation ?? [])
      .map((raw: unknown) => recommendResult(raw))
      .filter((r: SearchResult | null): r is SearchResult => r !== null);
    return items.length ? [{ title: String(w?.title ?? ''), items }] : [];
  });
}

export function formatRecommendations(
  kind: 'similar' | 'same_shop',
  ids: ProductIds,
  title: string | undefined,
  items: SearchResult[],
): string {
  const heading = kind === 'same_shop' ? 'More from the same shop' : 'Similar products';
  return [
    `🧭 **${heading}** for ${title ? `"${title}"` : `item \`${ids.itemId}\``}`,
    `📊 Showing ${items.length}`,
    '',
    formatResults(items),
  ].join('\n');
}

const isRecom = (c: CollectedResponse): boolean => c.url.includes('RecomWidget');

export async function recommendations(ids: ProductIds, kind: 'similar' | 'same_shop', limit: number) {
  const pageUrl = verdanzeUrl(`/product/${ids.shopId}/${ids.itemId}`);
  const { widgets, title } = await verdanzeCaptureAll(pageUrl, {
    apiMatches: ['RecomWidget', 'pdpMainInfo'],
    until: { done: (c) => c.some(isRecom), timeoutMs: 45000, scrollPx: 1200, intervalMs: 1500 },
    interact: async (page, got) => {
      const payload = await collectedJson<unknown>(got, isRecom, {
        timeoutMs: 15000,
        orThrow: new VerdanzeAPIError(
          'The product page did not load its recommendations. Check the IDs, or try again.',
        ),
      });
      const title = await page.evaluate(() => document.title).catch(() => undefined);
      return { widgets: pdpWidgets(payload), title };
    },
  });
  const pick =
    kind === 'same_shop'
      ? widgets.find((w) => /toko ini/i.test(w.title))
      : widgets.find((w) => !/toko ini/i.test(w.title));
  const items = (pick?.items ?? [])
    .filter((r) => String(r.itemid) !== ids.itemId)
    .slice(0, limit);
  const data = {
    kind,
    sourceShopId: ids.shopId,
    sourceItemId: ids.itemId,
    sourceTitle: title ?? null,
    results: items.map(resultData),
  };
  if (!items.length) {
    return {
      text: `Tokopedia shows no ${kind === 'same_shop' ? 'products from the same shop' : 'similar products'} for this product.`,
      data,
    };
  }
  return { text: formatRecommendations(kind, ids, title, items), data };
}
