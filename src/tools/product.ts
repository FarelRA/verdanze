import { z } from 'zod';
import { assemblePdp, loadPdpBlocks } from '../api/pdp.js';
import { collectedJson, gqlEntry, verdanzeCaptureAll, verdanzeUrl } from '../api/client.js';
import { searchResultsFromTokopedia } from './search/cards.js';
import { cached } from '../utils/cache.js';
import { ToolError } from '../utils/errors.js';
import { READ_ONLY, parseProductRef, productArgs, defineTool } from './shared.js';
import { formatComparison } from './product/compare.js';
import { formatProduct, productShape, summarizeProduct } from './product/summary.js';
import type { PdpResponse } from '../api/types/product.js';

/**
 * Tokopedia cannot open a product page by numeric ID alone: PDP URLs carry
 * the shop domain and product slug. The `url` returned by search results
 * is the locator; bare IDs get an honest pointer instead of a guess.
 */
export function resolvePdpUrl(args: {
  shopId?: string;
  itemId?: string;
  url?: string;
}): string {
  if (args.url) return args.url;
  if (args.shopId && args.itemId) {
    throw new ToolError(
      'Tokopedia cannot open a product by numeric ID alone. Pass the `url` from the search_products result for this product.',
    );
  }
  throw new ToolError('Please provide the product `url` from search_products.');
}

/**
 * Search candidates for a product URL that would not load: derive keywords
 * from the slug and list the closest live results so the caller can pick
 * the right one in a follow-up call. Best-effort; empty when search fails.
 */
export async function searchCandidatesText(url: string): Promise<string> {
  try {
    const seg = new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? '';
    const keywords = seg
      .replace(/-\d+$/g, '')
      .replace(/-/g, ' ')
      .trim()
      .slice(0, 60);
    if (!keywords) return '';
    const payload = await verdanzeCaptureAll(
      verdanzeUrl(`/search?st=product&q=${encodeURIComponent(keywords)}&page=1&ob=23`),
      {
        apiMatches: ['SearchProductV5Query'],
        interact: (_page, got) =>
          collectedJson<unknown>(got, 'SearchProductV5Query', { timeoutMs: 30000 }).catch(
            () => undefined,
          ),
      },
    ).catch(() => undefined);
    const products = gqlEntry<any>(payload)?.data?.searchProductV5?.data?.products ?? [];
    const items = searchResultsFromTokopedia(products);
    if (!items.length) return '';
    return (
      `\nClosest live matches for "${keywords}":\n` +
      items.slice(0, 3).map((r) => `- ${r.name} — ${r.url ?? ''}`).join('\n')
    );
  } catch {
    return '';
  }
}

function fetchProductByUrl(url: string) {
  return cached(['product', url], async () => {
    const blocks = await loadPdpBlocks(url);
    const data: PdpResponse = assemblePdp(blocks);
    if (!data.data?.item || !data.data?.product_price) {
      const candidates = await searchCandidatesText(url);
      throw new ToolError(`Could not read product data. Check the URL.${candidates}`);
    }
    const summary = summarizeProduct(data.data);
    return { text: formatProduct(data.data, summary), data: summary };
  });
}

export function registerProductTools(): void {
  defineTool(
    'compare_products',
    {
      description:
        'Compare 2-5 Tokopedia products side by side: price, voucher price, discount, rating, units sold, stock, shop and shipping, ' +
        'and which is cheapest. Products load in parallel tabs, each with its own page load. Pass product URLs from search_products.',
      inputSchema: {
        products: z
          .array(z.string())
          .min(2)
          .max(5)
          .describe(
            'The products, each as a product URL or "shopId/itemId", e.g. ["https://www.tokopedia.com/shop/product-slug"]',
          ),
      },
      outputSchema: { products: z.array(z.object(productShape)) },
      annotations: READ_ONLY,
    },
    async ({ products }) => {
      const settled = await Promise.allSettled(
        products.map(async (ref) => {
          if (/^https?:\/\//i.test(ref)) return fetchProductByUrl(ref);
          const parsed = parseProductRef(ref);
          if (!parsed) {
            throw new ToolError(`"${ref}" is not a product URL or a "shopId/itemId" pair.`);
          }
          throw new ToolError(
            'Tokopedia cannot open a product by numeric ID alone. Pass the product URL from search_products for each entry.',
          );
        }),
      );
      const summaries = settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value.data] : []));
      const skipped = settled.flatMap((s, i) =>
        s.status === 'rejected' ? [`"${products[i]}" (${s.reason instanceof Error ? s.reason.message : String(s.reason)})`] : [],
      );
      if (summaries.length < 2) {
        const first = settled.find((s) => s.status === 'rejected');
        throw first && first.status === 'rejected'
          ? first.reason
          : new ToolError('Could not read at least two of the products to compare.');
      }
      const note = skipped.length ? `ℹ️ Skipped ${skipped.join('; ')}.\n\n` : '';
      return { text: note + formatComparison(summaries), data: { products: summaries } };
    },
  );

  defineTool(
    'get_product_detail',
    {
      description:
        'Get one Tokopedia product: title, price, discount, brand, condition, category, rating, stock, specs, ' +
        'shipping, a seller summary, and the full description text. ' +
        'Pass the product URL from search_products. For per-variant prices, use get_product_variants.',
      inputSchema: productArgs,
      outputSchema: productShape,
      annotations: READ_ONLY,
    },
    (args) => fetchProductByUrl(resolvePdpUrl(args)),
  );
}
