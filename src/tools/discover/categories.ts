import {
  VerdanzeAPIError,
  collectedJson,
  gqlEntry,
  verdanzeCaptureAll,
  verdanzeUrl,
} from '../../api/client.js';
import { loadPageCache } from '../../api/pageCache.js';
import type { SearchResult } from '../../api/types/search.js';
import { cached } from '../../utils/cache.js';
import { ToolError } from '../../utils/errors.js';
import { formatCount } from '../../utils/format.js';
import { searchResultsFromTokopedia } from '../search/cards.js';
import { formatResults, resultData } from '../search/format.js';

export const FEED_API = 'productRecommendationWidget';

interface CategoryNode {
  catid: number;
  display_name: string;
  /** Tokopedia category path, e.g. komputer-laptop/aksesoris-komputer-laptop/mouse-keyboard-bundle. */
  path: string;
  children?: CategoryNode[] | null;
}

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Parse a formatted IDR amount like "Rp46.600" into raw IDR, or undefined. */
function parseIdr(text: string | null | undefined): number | undefined {
  if (!text) return undefined;
  const digits = text.replace(/[^0-9]/g, '');
  if (!digits) return undefined;
  const n = Number(digits);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * Map one Tokopedia recommendation item (category widget or PDP widget
 * payloads share this shape) into a search result row.
 */
export function recommendResult(raw: unknown): SearchResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, any>;
  const name = str(p.name).trim();
  if (!name) return null;
  const priceIdr = num(p.priceInt ?? p.productPriceInt ?? p.price) || parseIdr(str(p.productPriceFmt ?? p.priceFmt));
  if (!priceIdr) return null;
  const beforeIdr = num(p.slashedPriceInt ?? p.originalPriceInt) || parseIdr(str(p.productSlashedPrice ?? p.slashedPriceFmt));
  const shop = (p.shop ?? {}) as Record<string, unknown>;
  return {
    itemid: num(p.idInt ?? p.id),
    shopid: str(shop.id ?? shop.shopID ?? p.shopID),
    name,
    price: priceIdr * 100000,
    priceMin: priceIdr * 100000,
    priceMax: priceIdr * 100000,
    priceBeforeDiscount:
      beforeIdr && beforeIdr * 100000 > priceIdr * 100000 ? beforeIdr * 100000 : undefined,
    currency: 'IDR',
    ratingStar: num(p.rating) || undefined,
    discountPercent: num(p.productDiscountPercentage ?? p.discountPercentage) || undefined,
    sold: num(p.countReview ?? p.reviewCount) || undefined,
    shopLocation: str(shop.city ?? shop.location ?? p.shopLocation) || undefined,
    isOfficialShop: shop.isOfficial === true || shop.is_official === true,
  };
}

/** All recommendation items across widget payloads, de-duplicated. */
export const recommendItems = (payloads: unknown[]): SearchResult[] => {
  const seen = new Map<string, SearchResult>();
  for (const payload of payloads) {
    const entry = gqlEntry<any>(payload);
    const widgets = entry?.data?.productRecommendationWidget?.data ?? [];
    for (const w of widgets) {
      for (const item of w?.recommendation ?? []) {
        const r = recommendResult(item);
        if (r && !seen.has(`${r.shopid}/${r.itemid}`)) seen.set(`${r.shopid}/${r.itemid}`, r);
      }
    }
  }
  return [...seen.values()];
};

export function findCategory(nodes: CategoryNode[], catid: number): CategoryNode | undefined {
  for (const n of nodes) {
    if (n.catid === catid) return n;
    const hit = findCategory(n.children ?? [], catid);
    if (hit) return hit;
  }
  return undefined;
}

/** The category page path for a node, from its Tokopedia identifier. */
export function categoryPath(c: CategoryNode): string {
  return `/p/${c.path}`;
}

const ID_NOTE = 'These are Tokopedia category IDs for browse_category.';

export const categorySummary = (n: CategoryNode) => ({
  id: String(n.catid),
  name: n.display_name,
  subcategoryCount: n.children?.length ?? 0,
});

export function formatCategories(nodes: CategoryNode[], parent?: CategoryNode): string {
  const lines = [
    parent
      ? `🗂 **${parent.display_name}** (\`${parent.catid}\`): ${nodes.length} subcategories`
      : `🗂 **Tokopedia categories** (${nodes.length})`,
    '',
    ...nodes.map((n, i) => {
      const subs = n.children?.length;
      return `${i + 1}. ${n.display_name} | 🆔 \`${n.catid}\`${subs ? ` | ${subs} subcategories` : ''}`;
    }),
    '',
    parent
      ? '💡 Pass an ID to browse_category to list its products.'
      : '💡 Pass an ID to get_categories for its subcategories, or to browse_category for its products.',
    ID_NOTE,
  ];
  return lines.join('\n');
}

/**
 * Build the taxonomy from the category index page cache. Every category
 * node entry is keyed `AllCategoryResp<serial>` with `child` references
 * to other entries; roots are the entries nothing else lists as a child.
 */
export function buildCategoryTree(cacheObj: Record<string, unknown>): CategoryNode[] {
  const nodeFor = (key: string, depth: number): CategoryNode | null => {
    const raw = cacheObj[key];
    if (!raw || typeof raw !== 'object') return null;
    const c = raw as Record<string, unknown>;
    const identifier = str(c.identifier);
    let children: CategoryNode[] = [];
    if (depth > 0 && Array.isArray(c.child)) {
      for (const ref of c.child) {
        const refId = ref && typeof ref === 'object' ? str((ref as Record<string, unknown>).id) : '';
        if (!refId) continue;
        const child = nodeFor(refId, depth - 1);
        if (child?.display_name) children.push(child);
      }
    }
    return {
      catid: num(c.id),
      display_name: str(c.name),
      path: identifier.replace(/_/g, '/'),
      children,
    };
  };

  const allKeys = Object.keys(cacheObj).filter((k) => /^AllCategoryResp\d+$/.test(k));
  const childKeys = new Set<string>();
  for (const key of allKeys) {
    const c = cacheObj[key] as Record<string, unknown> | undefined;
    if (!c || !Array.isArray(c.child)) continue;
    for (const ref of c.child) {
      if (ref && typeof ref === 'object') childKeys.add(str((ref as Record<string, unknown>).id));
    }
  }
  const roots: CategoryNode[] = [];
  for (const key of allKeys) {
    if (childKeys.has(key)) continue;
    const node = nodeFor(key, 1);
    if (node?.display_name) roots.push(node);
  }
  return roots;
}

/** The category tree changes rarely and both category tools need it, so it is kept an hour. */
export const fetchCategoryTree = (): Promise<CategoryNode[]> =>
  cached(['category-tree'], async () => {
    const cacheObj = await verdanzeCaptureAll(verdanzeUrl('/p/'), {
      apiMatches: [],
      interact: async (page) => loadPageCache(page),
    });
    if (!cacheObj) throw new VerdanzeAPIError('Tokopedia returned an empty category tree.');
    const tree = buildCategoryTree(cacheObj);
    if (!tree.length) throw new VerdanzeAPIError('Tokopedia returned an empty category tree.');
    return tree;
  }, 60 * 60 * 1000);

export async function requireCategory(catid: string): Promise<CategoryNode> {
  const node = findCategory(await fetchCategoryTree(), Number(catid));
  if (!node) {
    throw new ToolError(
      `${catid} is not a Tokopedia category. Call get_categories for valid IDs.`,
    );
  }
  return node;
}

export function formatCategoryListing(
  category: CategoryNode,
  items: SearchResult[],
  total: number,
  sortLabel: string,
  opts?: { page?: number; limit?: number },
): string {
  const page = opts?.page ?? 1;
  const lines = [
    `🗂 **${category.display_name}** (\`${category.catid}\`), ${sortLabel}`,
    `📊 ${formatCount(total)} products | showing ${items.length}${page > 1 ? ` | Page ${page}` : ''}`,
    '',
    formatResults(items),
  ];
  if (opts?.limit && items.length === opts.limit && page * opts.limit < total) {
    lines.push('', `📄 Use page=${page + 1} for more.`);
  }
  return lines.join('\n');
}

const dedupeResults = (items: SearchResult[]): SearchResult[] => [
  ...new Map(items.map((r) => [`${r.shopid}/${r.itemid}`, r])).values(),
];

type CategorySort = 'recommended' | 'top_sales' | 'newest' | 'price_low' | 'price_high';

const SORT_OB: Record<Exclude<CategorySort, 'recommended'>, string> = {
  top_sales: '8',
  newest: '5',
  price_low: '3',
  price_high: '4',
};

function mapGridProducts(gridData: any[] | undefined): SearchResult[] {
  return dedupeResults(
    (gridData ?? []).map((raw: any) =>
      searchResultsFromTokopedia([
        {
          id: str(raw.id ?? raw.idInt),
          name: str(raw.name),
          url: str(raw.url),
          price: {
            number: num(raw.priceInt) || undefined,
            discountPercentage: num(raw.discountPercentage) || undefined,
            original: str(raw.originalPrice) || undefined,
          },
          rating: raw.rating ? String(raw.rating) : undefined,
          shop: {
            id: '',
            name: str(raw.shopName ?? raw.shop?.name),
            city: str(raw.shopLocation ?? raw.shop?.location),
            tier: raw.shopIsOfficial ? 2 : 0,
          },
        },
      ]),
    ).flat(),
  );
}

export async function browseCategory(catid: string, sort: CategorySort, limit: number, page: number) {
  const category = await requireCategory(catid);
  const dataOf = (total: number, items: SearchResult[]) => ({
    category: { id: String(category.catid), name: category.display_name },
    sort,
    page,
    total,
    results: items.map(resultData),
  });

  // The category page grid answers both views: the default ranking, and
  // sorted listings through its own `ob` page parameter.
  const qs = new URLSearchParams({ page: String(page) });
  if (sort !== 'recommended') qs.set('ob', SORT_OB[sort]);
  const url = verdanzeUrl(`${categoryPath(category)}?${qs.toString()}`);
  const payload = await verdanzeCaptureAll<unknown>(url, {
    apiMatches: ['SearchProductQuery'],
    interact: (_page, got) =>
      collectedJson<unknown>(got, 'SearchProductQuery', {
        timeoutMs: 45000,
        orThrow: new VerdanzeAPIError('The category page did not load its products. Try again.'),
      }),
  });
  const grid = gqlEntry<any>(payload)?.data?.CategoryProducts;
  const total: number = num(grid?.count);
  const items = mapGridProducts(grid?.data).slice(0, limit);
  if (!items.length) {
    return { text: `No products listed in ${category.display_name}.`, data: dataOf(total, []) };
  }
  const label = sort === 'recommended' ? 'recommended' : `sorted by ${sort.replace('_', ' ')}`;
  return {
    text: formatCategoryListing(category, items, total, label, { page, limit }),
    data: dataOf(total, items),
  };
}
