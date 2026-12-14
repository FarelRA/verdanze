import { z } from 'zod';
import {
  VerdanzeAPIError,
  collectedJson,
  gqlEntry,
  verdanzeCaptureAll,
  verdanzeUrl,
} from '../api/client.js';
import { cached } from '../utils/cache.js';
import { READ_ONLY, defineTool, fuzzyMatch, limitArg } from './shared.js';
import { searchResultsFromTokopedia } from './search/cards.js';
import { formatResultList, resultData, searchShape } from './search/format.js';
import type {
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
 * Unresolvable filters degrade to a note and an unfiltered search rather
 * than failing the call: a caller that phrased a location differently
 * still gets results.
 */
async function resolveFilterParams(
  query: string,
  filters: Pick<SearchFilters, 'location' | 'minRating'>,
): Promise<{ resolved: Record<string, string>; notes: string[] }> {
  const url = buildSearchUrl(query, 1, 'relevance', {}, {});
  const notes: string[] = [];
  let payload: unknown;
  try {
    payload = await verdanzeCaptureAll<unknown>(url, {
      apiMatches: ['FilterSortProductQuery'],
      interact: (_page, got) =>
        collectedJson<unknown>(got, 'FilterSortProductQuery', {
          timeoutMs: 30000,
          orThrow: new VerdanzeAPIError(
            'Tokopedia did not return its search filters. Try the search again without those filters.',
          ),
        }),
    });
  } catch {
    return {
      resolved: {},
      notes: ['Tokopedia search filters were unavailable, so location/rating filters were not applied.'],
    };
  }
  const groups = gqlEntry<TokopediaFilterSortPayload>(payload).data?.filter_sort_product?.data?.filter ?? [];
  interface Opt { key: string; value: string; title: string; name: string }
  const options: Opt[] = [];
  for (const g of groups) {
    for (const o of g.options ?? []) {
      if (o?.key && o?.value) options.push({ key: o.key, value: o.value, title: g.title ?? '', name: o.name ?? '' });
      for (const c of o?.child ?? []) {
        if (c?.key && c?.value) options.push({ key: c.key, value: c.value, title: g.title ?? '', name: c.name ?? '' });
      }
    }
  }
  const resolved: Record<string, string> = {};

  if (filters.location) {
    const exact = options.find((o) => o.name.trim().toLowerCase() === filters.location!.trim().toLowerCase());
    const picked = exact ?? options.find((o) => o.name === fuzzyMatch(filters.location ?? '', options.map((o) => o.name)));
    if (picked) {
      resolved[picked.key] = picked.value;
      if (!exact) notes.push(`Location "${filters.location}" matched Tokopedia’s "${picked.name}".`);
    } else {
      notes.push(`Location "${filters.location}" is not a Tokopedia filter option, so it was not applied. Available locations include: ${options.slice(0, 8).map((o) => o.name).join(', ')}.`);
    }
  }
  if (filters.minRating !== undefined) {
    const hit = options.find(
      (o) => /rating/i.test(o.title) && o.name.trim().startsWith(String(filters.minRating)),
    );
    if (hit) resolved[hit.key] = hit.value;
    else notes.push(`A ${filters.minRating}-star rating filter was not offered for this search, so it was not applied.`);
  }
  return { resolved, notes };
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
        limit: limitArg(20,  'results to show from the page'),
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
        const notes: string[] = [];
        const { resolved, notes: resolveNotes } =
          filters.location || filters.minRating !== undefined
            ? await resolveFilterParams(query, filters)
            : { resolved: {}, notes: [] };
        notes.push(...resolveNotes);

        const runSearch = async (q: string, f: SearchFilters, r: Record<string, string>) => {
          const searchUrl = buildSearchUrl(q, page, sort, f, r);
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
          return { sp, items: searchResultsFromTokopedia(sp?.data?.products) };
        };

        const filtered = Object.values(filters).some((v) => v !== undefined);
        let { sp, items } = await runSearch(query, filters, resolved);
        let effectiveQuery = query;
        if (items.length === 0 && filtered) {
          notes.push('No products matched those filters; retrying without them.');
          ({ sp, items } = await runSearch(query, {}, {}));
        }
        if (items.length === 0) {
          const words = query.trim().split(/\s+/);
          if (words.length > 1) {
            effectiveQuery = words.slice(0, -1).join(' ');
            notes.push(`Still no products; broadening the query to "${effectiveQuery}".`);
            ({ sp, items } = await runSearch(effectiveQuery, {}, {}));
          }
        }
        const totalCount = sp?.header?.totalData ?? items.length;
        const moreFlag = /has_more=(true|false)/.exec(sp?.header?.additionalParams ?? '')?.[1];
        const nomore = moreFlag !== undefined ? moreFlag !== 'true' : items.length === 0;
        const noteText = notes.length ? `${notes.join('\n')}\n\n` : '';
        return {
          text: items.length
            ? noteText +
              formatResultList(items, {
                title: `🛒 Search Results for "${effectiveQuery}"`,
                page,
                limit,
                totalCount,
                nomore,
              })
            : `${noteText}No products found for "${query}". Try a different keyword.`,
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
