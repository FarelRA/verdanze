import { asNumber } from '../../utils/format.js';
import type { SearchResult, TokopediaSearchProduct } from '../../api/types/search.js';
import { rememberShopDomain } from '../shared.js';

/** Parse a formatted IDR amount like "Rp46.600" into raw IDR, or undefined. */
function parseIdr(text: string | null | undefined): number | undefined {
  if (!text) return undefined;
  const digits = text.replace(/[^0-9]/g, '');
  if (!digits) return undefined;
  const n = Number(digits);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** A "min - max" price range text into its two ends, when both parse. */
function parseRange(text: string | null | undefined): [number, number] | undefined {
  if (!text || !text.includes('-')) return undefined;
  const [a, b] = text.split('-').map((s) => parseIdr(s));
  return a !== undefined && b !== undefined && b > a ? [a, b] : undefined;
}

/**
 * Flatten a Tokopedia search response into products for the shared
 * formatter. Prices arrive as raw IDR amounts and are scaled by 100000
 * to match the shape every downstream formatter expects.
 */
export function searchResultsFromTokopedia(
  products: TokopediaSearchProduct[] | null | undefined,
): SearchResult[] {
  return (products ?? []).flatMap((p) => {
    const name = p.name?.trim();
    const priceIdr = asNumber(p.price?.number);
    if (!name || priceIdr === null) return [];
    const range = parseRange(p.price?.range);
    const price = priceIdr * 100000;
    const beforeIdr = parseIdr(p.price?.original);
    const rating = p.rating ? asNumber(p.rating) ?? undefined : undefined;
    const domain = (() => {
      try { return new URL(p.url).pathname.split('/').filter(Boolean)[0]; } catch { return undefined; }
    })();
    if (domain) rememberShopDomain(p.shop?.id ?? 0, domain);
    return [
      {
        itemid: Number(p.meta?.parentID ?? p.meta?.parentID_str_auto_ ?? p.parent_id_str ?? p.parent_id ?? p.id) || 0,
        shopid: p.shop?.id ? String(p.shop.id) : '',
        url: p.url ? p.url.split('?')[0] : undefined,
        name,
        price: range ? range[0] * 100000 : price,
        priceMin: range ? range[0] * 100000 : price,
        priceMax: range ? range[1] * 100000 : price,
        priceBeforeDiscount: beforeIdr !== undefined && beforeIdr * 100000 > price ? beforeIdr * 100000 : undefined,
        currency: 'IDR',
        ratingStar: rating,
        discountPercent:
          p.price?.discountPercentage && p.price.discountPercentage > 0
            ? p.price.discountPercentage
            : undefined,
        shopLocation: p.shop?.city || undefined,
        isOfficialShop: p.shop?.tier === 2,
      },
    ];
  });
}
