import { z } from 'zod';
import { assemblePdp, loadPdpBlocks } from '../api/pdp.js';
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

function fetchProductByUrl(url: string) {
  return cached(['product', url], async () => {
    const blocks = await loadPdpBlocks(url);
    const data: PdpResponse = assemblePdp(blocks);
    if (!data.data?.item || !data.data?.product_price) {
      throw new ToolError('Could not read product data. Check the URL.');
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
      const urls = products.map((ref) => {
        if (/^https?:\/\//i.test(ref)) return ref;
        const parsed = parseProductRef(ref);
        if (!parsed) {
          throw new ToolError(`"${ref}" is not a product URL or a "shopId/itemId" pair.`);
        }
        throw new ToolError(
          'Tokopedia cannot open a product by numeric ID alone. Pass the product URL from search_products for each entry.',
        );
      });
      const fetched = await Promise.all(urls.map((u) => fetchProductByUrl(u)));
      const summaries = fetched.map((f) => f.data);
      return { text: formatComparison(summaries), data: { products: summaries } };
    },
  );

  defineTool(
    'get_product_detail',
    {
      description:
        'Get one Tokopedia product: title, price, discount, brand, condition, category, rating, stock, specs, ' +
        'shipping, a seller summary, and the first 400 characters of the description (the result says when truncated). ' +
        'Pass the product URL from search_products. For per-variant prices, use get_product_variants.',
      inputSchema: productArgs,
      outputSchema: productShape,
      annotations: READ_ONLY,
    },
    (args) => fetchProductByUrl(resolvePdpUrl(args)),
  );
}
