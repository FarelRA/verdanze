/** Ways to find products besides a keyword search: suggestions, categories, recommendations. */
import { z } from 'zod';
import { cached } from '../utils/cache.js';
import {
  browseCategory,
  categorySummary,
  fetchCategoryTree,
  formatCategories,
  requireCategory,
} from './discover/categories.js';
import { recommendations } from './discover/recommendations.js';
import { autocomplete, formatSuggestions, trending } from './discover/suggestions.js';
import { searchResultShape } from './search/format.js';
import {
  defineTool,
  limitArg,
  numericId,
  productArgs,
  READ_ONLY,
  requireProductIds,
} from './shared.js';

export function registerDiscoverTools(): void {
  defineTool(
    'get_search_suggestions',
    {
      description:
        'Get Tokopedia search suggestions. With a partial `query` ("mouse wirel"), returns the completions the Tokopedia search ' +
        'box offers ("mouse wireless", "mouse wireless silent click"). Without one, returns the searches trending on ' +
        'Tokopedia now. Use the results as search_products queries.',
      inputSchema: {
        query: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe('Partial search text to complete. Omit for trending searches.'),
      },
      outputSchema: {
        query: z.string().nullable(),
        suggestions: z.array(z.string()),
      },
      annotations: READ_ONLY,
    },
    async ({ query }) => {
      const { list, note } = await cached(['suggest', query ?? ''], async () => {
        try {
          const got = query ? await autocomplete(query) : await trending();
          return { list: got, note: '' };
        } catch {
          if (query) {
            const fallback = await trending().catch(() => []);
            if (fallback.length) {
              return { list: fallback, note: `Tokopedia returned no suggestions for "${query}"; showing trending searches instead.` };
            }
          }
          return { list: [] as string[], note: '' };
        }
      });
      const title = query
        ? `🔎 Search suggestions for "${query}"`
        : '🔥 Trending searches on Tokopedia';
      return {
        text: list.length
          ? (note ? `ℹ️ ${note}\n\n` : '') + formatSuggestions(title, list)
          : `No suggestions for "${query ?? ''}". Try fewer or different letters.`,
        data: { query: query ?? null, suggestions: list },
      };
    },
  );

  defineTool(
    'get_categories',
    {
      description:
        "List Tokopedia's product categories. Without `categoryId`, returns the top-level categories. With one, returns " +
        'its subcategories. The IDs are storefront category IDs for browse_category; the category IDs inside ' +
        'product data (get_product_detail) are a different numbering and do not work here.',
      inputSchema: {
        categoryId: numericId(
          'A storefront category ID from an earlier get_categories call',
        ).optional(),
      },
      outputSchema: {
        parent: z.object({ id: z.string(), name: z.string() }).nullable(),
        categories: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            subcategoryCount: z.number(),
          }),
        ),
      },
      annotations: READ_ONLY,
    },
    async ({ categoryId }) => {
      if (!categoryId) {
        const nodes = await fetchCategoryTree();
        return {
          text: formatCategories(nodes),
          data: { parent: null, categories: nodes.map(categorySummary) },
        };
      }
      const parent = await requireCategory(categoryId).catch(async () => {
        const top = await fetchCategoryTree().catch(() => []);
        return {
          invalid: true as const,
          top,
        };
      });
      if ('invalid' in parent) {
        const top = parent.top;
        return {
          text:
            `ℹ️ "${categoryId}" is not a storefront category ID. Top-level categories:\n` +
            top.slice(0, 15).map((n) => `- ${n.display_name} (\`${n.catid}\`)`).join('\n'),
          data: { parent: null, categories: top.map(categorySummary) },
        };
      }
      const parentData = { id: String(parent.catid), name: parent.display_name };
      if (!parent.children?.length) {
        return {
          text: `🗂 **${parent.display_name}** (\`${parent.catid}\`) has no subcategories. Pass its ID to browse_category to list its products.`,
          data: { parent: parentData, categories: [] },
        };
      }
      return {
        text: formatCategories(parent.children, parent),
        data: { parent: parentData, categories: parent.children.map(categorySummary) },
      };
    },
  );

  defineTool(
    'browse_category',
    {
      description:
        'List products in a Tokopedia category: names, prices, sold counts, ratings, seller location, IDs and URLs, ' +
        'plus how many products the category holds. Takes a storefront category ID from get_categories; the category ' +
        'IDs inside product data are a different numbering and are rejected. Page through results with `page`.',
      inputSchema: {
        categoryId: numericId('Storefront category ID from get_categories'),
        sort: z
          .enum(['recommended', 'top_sales', 'newest', 'price_low', 'price_high'])
          .default('recommended')
          .describe("Sort order (default: recommended, Tokopedia's own ranking for the category)"),
        limit: limitArg(20,  'products'),
        page: z.number().int().min(1).default(1).describe('Page number (default: 1)'),
      },
      outputSchema: {
        category: z.object({ id: z.string(), name: z.string() }),
        sort: z.string(),
        page: z.number(),
        total: z.number(),
        results: z.array(searchResultShape),
      },
      annotations: READ_ONLY,
    },
    ({ categoryId, sort, limit, page }) =>
      cached(['category', categoryId, sort, limit, page], async () => {
        try {
          return await browseCategory(categoryId, sort, limit, page);
        } catch (e) {
          if (!/is not a Tokopedia category/.test(String(e instanceof Error ? e.message : e))) throw e;
          const top = await fetchCategoryTree().catch(() => []);
          return {
            text:
              `ℹ️ "${categoryId}" is not a storefront category ID, so no products were listed. ` +
              `Call get_categories for valid IDs — top-level includes: ` +
              top.slice(0, 10).map((n) => `${n.display_name} (\`${n.catid}\`)`).join(', ') +
              '.',
            data: {
              category: { id: categoryId, name: 'Unknown category' },
              sort,
              page,
              total: 0,
              results: [],
            },
          };
        }
      }),
  );

  defineTool(
    'get_recommendations',
    {
      description:
        'List the products Tokopedia recommends on a product page: `similar` is the "You may also like" feed of ' +
        'related products from any shop, `same_shop` is the "From the same shop" feed. Returns names, prices, sold ' +
        'counts, ratings, IDs and URLs. The source product itself is excluded. Provide shopId + itemId, or a product URL.',
      inputSchema: {
        ...productArgs,
        kind: z
          .enum(['similar', 'same_shop'])
          .default('similar')
          .describe(
            "similar: related products from any shop (default). same_shop: the seller's other products",
          ),
        limit: limitArg(20,  'products'),
      },
      outputSchema: {
        kind: z.enum(['similar', 'same_shop']),
        sourceShopId: z.string(),
        sourceItemId: z.string(),
        sourceTitle: z.string().nullable(),
        results: z.array(searchResultShape),
      },
      annotations: READ_ONLY,
    },
    ({ kind, limit, ...product }) => {
      const ids = requireProductIds(product);
      return cached(['recommend', ids.shopId, ids.itemId, kind, limit], () =>
        recommendations(ids, kind, limit),
      );
    },
  );
}
