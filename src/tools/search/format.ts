import { z } from 'zod';
import type { SearchResult } from '../../api/types/search.js';
import { BASE_URL, CURRENCY } from '../../browser/config.js';
import {
  amount,
  asNumber,
  asText,
  formatCount,
  formatPrice,
  formatPriceRange,
} from '../../utils/format.js';

export const searchResultShape = z.object({
  shopId: z.string(),
  itemId: z.string(),
  url: z.string(),
  name: z.string(),
  currency: z.string(),
  price: z
    .number()
    .describe('Current price before any voucher; the lowest when variants differ'),
  priceMax: z.number().nullable(),
  priceBeforeDiscount: z.number().nullable(),
  priceWithVoucher: z.number().nullable(),
  rating: z.number().nullable(),
  discountPercent: z.number().nullable().describe('Discount percent, when Tokopedia sends one'),
  sold: z.string().nullable().describe('Units sold, as a count or as Tokopedia displays it'),
  location: z.string().nullable(),
  officialShop: z.boolean().describe('True only when the listing is from an Official Store shop'),
});

export const searchShape = {
  totalCount: z.number(),
  page: z.number(),
  hasMore: z.boolean(),
  results: z.array(searchResultShape),
};

export function resultData(r: SearchResult): z.infer<typeof searchResultShape> {
  const price = amount(r.priceMin) ?? amount(r.price) ?? 0;
  const priceMax = amount(r.priceMax);
  const before = amount(r.priceBeforeDiscount);
  return {
    shopId: String(r.shopid),
    itemId: String(r.itemid),
    url: r.url ?? `${BASE_URL}/product/${r.shopid}/${r.itemid}`,
    name: asText(r.name) ?? '',
    currency: asText(r.currency) ?? CURRENCY,
    price,
    priceMax: priceMax !== null && priceMax > price ? priceMax : null,
    priceBeforeDiscount: before !== null && before > price ? before : null,
    priceWithVoucher: amount(r.priceWithVoucher),
    rating: asNumber(r.ratingStar),
    discountPercent: r.discountPercent ?? null,
    sold: asText(r.soldText) ?? (r.sold === undefined ? null : String(r.sold)),
    location: asText(r.shopLocation),
    officialShop: Boolean(r.isOfficialShop),
  };
}

/** Numbered product entries, the first numbered `firstRank`. */
export function formatResults(items: SearchResult[], firstRank = 1): string {
  return items
    .map((r, i) => {
      const rating = r.ratingStar ? `⭐ ${r.ratingStar.toFixed(1)}` : '⭐ N/A';
      const discount = r.discountPercent ? ` | 🏷 -${r.discountPercent}%` : '';
      // Newer cards give a pre-formatted string ("20k+ sold"); older ones a raw count.
      const soldLabel = r.soldText ? r.soldText : r.sold ? `${formatCount(r.sold)} sold` : '';
      const soldText = soldLabel ? ` | 📦 ${soldLabel}` : '';
      const official = r.isOfficialShop ? ' [Official Store]' : '';
      const currency = r.currency || CURRENCY;
      return [
        `${firstRank + i}. **${r.name}**`,
        `   💰 ${formatPriceRange(r.price, r.priceMin || -1, r.priceMax || -1, currency)}` +
          (r.priceWithVoucher
            ? ` | 🎟 ${formatPrice(r.priceWithVoucher, currency)} with shop voucher`
            : ''),
        `   ${rating}${discount}${soldText} | 🏪 ${r.shopLocation || 'N/A'}${official} | 🆔 shop ${r.shopid} · item ${r.itemid}`,
        `   🔗 ${r.url ?? `${BASE_URL}/product/${r.shopid}/${r.itemid}`}`,
      ].join('\n');
    })
    .join('\n\n');
}

interface ResultListOptions {
  title: string;
  page: number;
  limit: number;
  totalCount: number;
  nomore: boolean;
}

/**
 * Render a page of normalised results. Shared by keyword search and a shop's
 * product listing, which both come back as search responses.
 */
export function formatResultList(items: SearchResult[], opts: ResultListOptions): string {
  const { page, limit, totalCount } = opts;
  const shown = items.slice(0, limit);
  // Estimate only: `items.length` is Tokopedia's per-request page size, but flattening
  // an ads card into multiple real_items (see flattenSearchItems) can inflate it
  // above that true size, undercounting totalPages. Tokopedia doesn't expose the real
  // page size otherwise, so this stays an approximation. It doesn't affect
  // pagination itself, only the displayed page count.
  const totalPages = totalCount > 0 ? Math.ceil(totalCount / items.length) : page;

  const lines: string[] = [
    opts.title,
    `📊 ${formatCount(totalCount)} total products | Page ${page}${totalPages > 1 ? `/${totalPages}` : ''}`,
    ``,
  ];

  lines.push(formatResults(shown, (page - 1) * limit + 1));

  if (!opts.nomore) {
    lines.push(``, `📄 Use page=${page + 1} to see more results.`);
  }
  return lines.join('\n');
}

// Sort option → Tokopedia search-URL params ("popular" is a shop listing's default).
export const SORT_MAP: Record<string, { sortBy: string; order?: string }> = {
  relevance: { sortBy: 'relevancy' },
  popular: { sortBy: 'pop' },
  newest: { sortBy: 'ctime' },
  top_sales: { sortBy: 'sales' },
  price_low: { sortBy: 'price', order: 'asc' },
  price_high: { sortBy: 'price', order: 'desc' },
};

interface SearchFilters {
  /** Whole currency units, as typed into Tokopedia's price-range box. */
  minPrice?: number;
  maxPrice?: number;
  minRating?: number;
  /** Seller location filter name as Tokopedia lists it, e.g. "DKI Jakarta". */
  location?: string;
  officialMallOnly?: boolean;
}

/**
 * Build the /search page URL. The filters are the page's own query params:
 * Tokopedia's app reads them and forwards them to its search operation, so
 * we never craft the API call.
 */
export function buildSearchPath(
  target: string | { shop: string },
  page: number,
  sort: string,
  filters: SearchFilters = {},
): string {
  const { sortBy, order } = SORT_MAP[sort] ?? SORT_MAP.relevance;
  const qs = new URLSearchParams({
    ...(typeof target === 'string' ? { keyword: target } : target),
    page: String(page - 1),
    sortBy,
  });
  if (order) qs.set('order', order);
  if (filters.minPrice !== undefined) qs.set('minPrice', String(filters.minPrice));
  if (filters.maxPrice !== undefined) qs.set('maxPrice', String(filters.maxPrice));
  if (filters.minRating !== undefined) qs.set('ratingFilter', String(filters.minRating));
  if (filters.location) qs.set('locations', filters.location);
  if (filters.officialMallOnly) qs.set('officialMall', 'true');
  return `/search?${qs.toString()}`;
}
