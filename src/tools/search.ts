import { z } from 'zod';
import {
  VerdanzeAPIError,
  collectedJson,
  gqlEntry,
  verdanzeCaptureAll,
  verdanzeUrl,
} from '../api/client.js';
import { cached } from '../utils/cache.js';
import { ToolError } from '../utils/errors.js';
import { READ_ONLY, defineTool, limitArg } from './shared.js';
import { searchResultsFromTokopedia } from './search/cards.js';
import { formatResultList, resultData, searchShape } from './search/format.js';
import type {
  SearchResult,
  TokopediaFilterSortPayload,
  TokopediaSearchPayload,
} from '../api/types/search.js';

const SORT_OB = {
  relevance: '23',
  newest: '5',
  top_sales: '8',
  price_low: '3',
  price_high: '4',
} as const;

type SearchSort = keyof typeof SORT_OB;

interface SearchFilters {
  minPrice?: number;
  maxPrice?: number;
  minRating?: number;
  location?: string;
  officialMallOnly?: boolean;
}

function buildSearchUrl(
  query: string,
  page: number,
  sort: SearchSort,
  filters: SearchFilters,
  resolved: Record<string, string>,
): string {
  const qs = new URLSearchParams({
    st: 'product',
    q: query,
    page: String(page),
    ob: SORT_OB[sort],
  });
  if (filters.minPrice !== undefined) qs.set('pmin', String(filters.minPrice));
  if (filters.maxPrice !== undefined) qs.set('pmax', String(filters.maxPrice));
  if (filters.officialMallOnly) qs.set('shop_tier', '2');
  for (const [k, v] of Object.entries(resolved)) qs.set(k, v);
  return verdanzeUrl(`/search?${qs.toString()}`);
}

/**
 * Resolve human filter values (a location name, a minimum rating) to the
 * page’s own filter parameters by capturing the filters response the
 * search page fires on load. Runs only when such a filter is present.
 */
async function resolveFilterParams(
  query: string,
  filters: Pick<SearchFilters, 'location' | 'minRating'>,
): Promise<Record<string, string>> {
  const url = buildSearchUrl(query, 1, 'relevance', {}, {});
  const payload = await verdanzeCaptureAll<unknown>(url, {
    apiMatches: ['FilterSortProductQuery'],
    interact: (_page, got) =>
      collectedJson<unknown>(got, 'FilterSortProductQuery', {
        timeoutMs: 30000,
        orThrow: new VerdanzeAPIError(
          'Tokopedia did not return its search filters. Try the search again without those filters.',
        ),
      }),
  });
  const groups = gqlEntry<TokopediaFilterSortPayload>(payload).data?.filter_sort_product?.data?.filter ?? [];
  const resolved: Record<string, string> = {};

  const findOption = (pick: (title: string, name: string) => boolean) => {
    for (const g of groups) {
      for (const o of g.options ?? []) {
        if (o?.key && o?.value && pick(g.title ?? '', o.name ?? '')) return { key: o.key, value: o.value };
        for (const c of o?.child ?? []) {
          if (c?.key && c?.value && pick(g.title ?? '', c.name ?? '')) return { key: c.key, value: c.value };
        }
      }
    }
    return null;
  };

  if (filters.location) {
    const want = filters.location.trim().toLowerCase();
    const hit = findOption((_t, name) => name.trim().toLowerCase() === want);
    if (!hit) {
      throw new ToolError(
        `Location "${filters.location}" is not one of Tokopedia’s filter options for this search. Check the spelling as Tokopedia names it, or drop the location filter.`,
      );
    }
    resolved[hit.key] = hit.value;
  }
  if (filters.minRating !== undefined) {
    const hit = findOption(
      (title, name) =>
        /rating/i.test(title) && name.trim().startsWith(String(filters.minRating)),
    );
    if (hit) resolved[hit.key] = hit.value;
  }
  return resolved;
}

export function registerSearchTools(): void {
  defineTool(
    'search_products',
    {
      description:
        'Search Tokopedia products by keyword. Filter by price range, minimum rating, seller location or Official Store, ' +
        "sort, and page through the results. Returns each product's name, price, " +
        'rating, seller location, shop and item IDs, and URL, plus total count and paging in the header. ' +
        'Prices are the lowest variant price (a range when variants differ). Tokopedia blocks anonymous searches, so this ' +
        'needs a signed-in session; sign in with `verdanze login` in a terminal if told you are signed out. ' +
        'Use the returned shopId/itemId with get_product_detail, get_product_variants, or get_product_reviews.',
      inputSchema: {
        query: z.string().min(1).describe('The search query, e.g. "laptop gaming", "sepatu nike"'),
        page: z.number().int().min(1).default(1).describe('Page number (default: 1)'),
        limit: limitArg(60, 20, 'results to show from the page'),
        sort: z
          .enum(['relevance', 'newest', 'top_sales', 'price_low', 'price_high'])
          .default('relevance')
          .describe('Sort order (default: relevance)'),
        minPrice: z
          .number()
          .min(0)
          .optional()
          .describe('Minimum price in whole currency units, e.g. 200000 for Rp200.000'),
        maxPrice: z.number().min(0).optional().describe('Maximum price in whole currency units'),
        minRating: z
          .number()
          .int()
          .min(1)
          .max(5)
          .optional()
          .describe('Only products rated at least this many stars (1-5)'),
        location: z
          .string()
          .optional()
          .describe('Seller location as Tokopedia names it, e.g. "Jakarta Selatan", "Bandung"'),
        officialMallOnly: z
          .boolean()
          .optional()
          .describe('Only products from Official Store shops'),
      },
      outputSchema: searchShape,
      annotations: READ_ONLY,
    },
    ({ query, page, limit, sort, ...filters }) =>
      cached(['search', query, page, limit, sort, JSON.stringify(filters)], async () => {
        const resolved =
          filters.location || filters.minRating !== undefined
            ? await resolveFilterParams(query, filters)
            : {};
        const searchUrl = buildSearchUrl(query, page, sort, filters, resolved);
        const payload = await verdanzeCaptureAll<unknown>(searchUrl, {
          apiMatches: ['SearchProductV5Query'],
          interact: (_page, got) =>
            collectedJson<unknown>(got, 'SearchProductV5Query', {
              timeoutMs: 45000,
              orThrow: new VerdanzeAPIError(
                'Tokopedia did not return search results for this page. Try again.',
              ),
            }),
        });
        const sp = gqlEntry<TokopediaSearchPayload>(payload).data?.searchProductV5;
        const items: SearchResult[] = searchResultsFromTokopedia(sp?.data?.products);
        const totalCount = sp?.header?.totalData ?? items.length;
        const filtered = Object.values(filters).some((v) => v !== undefined);
        const moreFlag = /has_more=(true|false)/.exec(sp?.header?.additionalParams ?? '')?.[1];
        const nomore = moreFlag !== undefined ? moreFlag !== 'true' : items.length === 0;
        return {
          text: items.length
            ? formatResultList(items, {
                title: `🛒 Search Results for "${query}"`,
                page,
                limit,
                totalCount,
                nomore,
              })
            : `No products found for "${query}"` +
              (filtered
                ? ' with these filters. Try loosening them.'
                : '. Try a different keyword.'),
          data: {
            totalCount,
            page,
            hasMore: !nomore,
            results: items.slice(0, limit).map(resultData),
          },
        };
      }),
  );
}
