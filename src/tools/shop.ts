import { z } from 'zod';
import {
  collectedJson,
  gqlEntry,
  verdanzeCaptureAll,
  verdanzeUrl,
} from '../api/client.js';
import { BASE_URL } from '../browser/config.js';
import { clickTextElement, exactly } from '../browser/buttons.js';
import { waitForCollected } from '../browser/capture.js';
import { loadPageCache } from '../api/pageCache.js';
import { resolveRef } from '../api/apolloCache.js';
import { cached } from '../utils/cache.js';
import { ToolError } from '../utils/errors.js';
import { formatCount } from '../utils/format.js';
import { formatResultList, resultData, searchShape } from './search/format.js';
import { READ_ONLY, fuzzyMatch, knownShopDomains, limitArg, numericId, defineTool, rememberShopDomain, resolveShopDomain } from './shared.js';
import { formatShop, formatShopResult } from './shop/format.js';
import type { SearchResult } from '../api/types/search.js';
import type { SearchUser, ShopBase } from '../api/types/shop.js';

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const parseIdr = (text: string | null | undefined): number | undefined => {
  if (!text) return undefined;
  const digits = text.replace(/[^0-9]/g, '');
  if (!digits) return undefined;
  const n = Number(digits);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/** The shop page URL for a domain slug, or the by-id route when only an ID is known. */
function shopPageUrl(shopId?: string, username?: string): string {
  return username ? verdanzeUrl(`/${username}`) : verdanzeUrl(`/shop/${shopId}`);
}

/** Raw AceSearchShopQuery payload for a shop search, or undefined when it never fired. */
async function captureShopSearch(query: string): Promise<unknown> {
  return verdanzeCaptureAll(
    verdanzeUrl(`/search?st=shop&q=${encodeURIComponent(query)}`),
    {
      apiMatches: ['AceSearchShopQuery'],
      interact: (_page, got) =>
        collectedJson<unknown>(got, 'AceSearchShopQuery', { timeoutMs: 45000 }).catch(() => undefined),
    },
  ).catch(() => undefined);
}

/** Recovery text listing shops this daemon already knows, newest last. */
function knownShopsText(): string {
  const known = knownShopDomains();
  return known.length
    ? `Known shops: ${known.slice(-10).map((k) => `${k.domain} (${k.shopId})`).join(', ')}.`
    : 'No shops are known yet — run search_products or search_shops first.';
}

/**
 * Find the `shopInfoByID` result object inside a shop page cache by its
 * Apollo key suffix, matching the entry the page itself populated.
 */
export function shopInfoFromCache(cacheObj: Record<string, unknown>): Record<string, any> | null {
  const key = Object.keys(cacheObj).find(
    (k) => k.includes('shopInfoByID') && k.endsWith('.result.0'),
  );
  if (!key) return null;
  const raw = cacheObj[key];
  if (!raw || typeof raw !== 'object') return null;
  // Sub-objects (shopCore, shopStats, goldOS, ...) arrive as Apollo
  // references to their own cache entries; resolve them in place.
  const resolved: Record<string, any> = {};
  for (const [field, value] of Object.entries(raw as Record<string, unknown>)) {
    resolved[field] = resolveRef(value, cacheObj);
  }
  return resolved;
}

/** Assemble the shared shop profile shape from a shopInfoByID result plus description. */
export function assembleShopBase(
  result: Record<string, any>,
  description?: string | null,
): ShopBase {
  const core = result.shopCore ?? {};
  const stats = result.shopStats ?? {};
  const favorite = result.favoriteData ?? {};
  const gold = result.goldOS ?? {};
  const closed = result.closedInfo ?? {};
  const openSince = str(result.createInfo?.openSince);
  const ctime = openSince ? Math.floor(Date.parse(openSince) / 1000) : undefined;
  return {
    shopid: str(core.shopID),
    name: str(core.name),
    description: description?.trim() ? description.trim() : null,
    account: { username: str(core.domain) || undefined },
    follower_count: num(favorite.totalFavorite) || undefined,
    item_count: num(result.activeProduct) || undefined,
    ctime: Number.isFinite(ctime) ? ctime : undefined,
    vacation: closed.closedNote ? true : undefined,
    is_official_shop: gold.isOfficial === true,
    is_preferred_plus_seller: gold.isGold === true,
    is_verified: Boolean(gold.badge),
    rating_star: num(stats.rating) || undefined,
  };
}

/** Load one shop page and read both its profile cache entry and description response. */
async function loadShop(shopId?: string, username?: string) {
  return verdanzeCaptureAll(shopPageUrl(shopId, username), {
    apiMatches: ['GetShopDescription'],
    interact: async (_page, got) => {
      // The shop profile lands in the page cache after first paint; poll
      // briefly until the shopInfoByID entry appears.
      let cacheObj = await loadPageCache(_page).catch(() => null);
      for (let attempt = 0; attempt < 12 && !(cacheObj && shopInfoFromCache(cacheObj)); attempt++) {
        await _page.waitForTimeout(1000);
        cacheObj = await loadPageCache(_page).catch(() => cacheObj);
      }
      const descPayload = await collectedJson<unknown>(got, 'GetShopDescription', {
        timeoutMs: 15000,
      }).catch(() => undefined);
      const descEntry = descPayload ? gqlEntry<any>(descPayload) : undefined;
      const description = str(descEntry?.data?.getShopDescription?.result?.[0]?.description) || null;
      return { cacheObj, description };
    },
  });
}

export function registerShopTools(): void {
  defineTool(
    'search_shops',
    {
      description:
        "Search Tokopedia shops (sellers) by name or keyword. Returns each shop's name, username, Official Store and Power Merchant badges, " +
        'location, and shop ID. ' +
        'Follow up with get_shop_info or get_shop_products. Needs a signed-in session.',
      inputSchema: {
        query: z.string().min(1).describe('Shop name or keyword, e.g. "logitech"'),
        limit: limitArg(10,  'shops'),
      },
      outputSchema: {
        query: z.string(),
        total: z.number(),
        shops: z.array(
          z.object({
            shopId: z.string(),
            username: z.string().nullable(),
            name: z.string(),
            badges: z.array(z.string()),
            rating: z.number().nullable(),
            followerCount: z.number().nullable(),
            productCount: z.number().nullable(),
            responseRate: z.number().nullable(),
            responseTimeSeconds: z.number().nullable(),
            location: z.string().nullable(),
            url: z.string(),
          }),
        ),
      },
      annotations: READ_ONLY,
    },
    ({ query, limit }) =>
      cached(['shop-search', query, limit], async () => {
        const payload = await captureShopSearch(query);
        const shopsRaw: any[] = gqlEntry<any>(payload)?.data?.aceSearchShop?.shops ?? [];
        for (const s of shopsRaw) rememberShopDomain(num(s.shop_id ?? s.old_shop_id), str(s.shop_domain) || undefined);
        const shops: SearchUser[] = shopsRaw.map((s) => ({
          shopid: str(s.shop_id ?? s.old_shop_id),
          username: str(s.shop_domain) || null,
          shopname: str(s.shop_name) || null,
          is_official_shop: s.is_official === true,
          ps_plus: Boolean(num(s.shop_gold_shop)) || s.is_pm_pro === true,
          items: s.shop_location ? [{ item_basic: { shop_location: str(s.shop_location) } }] : [],
        }));
        const shown = shops.slice(0, limit);
        const total = Math.max(shops.length, shown.length);
        const shopsData = shown.map((u) => ({
          shopId: String(u.shopid),
          username: u.username ?? null,
          name: u.shopname?.trim() || u.username || `Shop ${u.shopid}`,
          badges: [
            u.is_official_shop ? 'Official Store' : '',
            u.ps_plus ? 'Power Merchant' : '',
          ].filter(Boolean),
          rating: u.shop_rating ?? null,
          followerCount: u.follower_count ?? null,
          productCount: u.products ?? null,
          responseRate: u.response_rate ?? null,
          responseTimeSeconds: u.response_time ?? null,
          location:
            u.items?.find((i) => i.item_basic?.shop_location)?.item_basic?.shop_location ?? null,
          url: `${BASE_URL}/${u.username || `shop/${u.shopid}`}`,
        }));
        if (shown.length === 0) {
          return {
            text: `No shops found for "${query}". Try a different keyword.`,
            data: { query, total, shops: shopsData },
          };
        }
        return {
          text: [
            `🏪 Shops matching "${query}"`,
            `📊 Showing ${shown.length} of ${formatCount(total)}`,
            '',
            shown.map((u, i) => formatShopResult(u, i + 1)).join('\n\n'),
          ].join('\n'),
          data: { query, total, shops: shopsData },
        };
      }),
  );

  defineTool(
    'get_shop_info',
    {
      description:
        "Get a Tokopedia seller's profile: name, Official Store and Power Merchant badges, product and follower " +
        'counts, join date, and description. ' +
        "Pass the numeric shopId (from search_products or search_shops) or the shop's username. " +
        'Works without signing in.',
      inputSchema: {
        shopId: numericId('Numeric shop ID (from search_products or search_shops)').optional(),
        username: z
          .string()
          .optional()
          .describe('Shop username (with or without @), the part of the shop URL after the domain'),
      },
      outputSchema: {
        shopId: z.string(),
        name: z.string(),
        username: z.string().nullable(),
        badges: z.array(z.string()),
        rating: z.number().nullable(),
        productCount: z.number().nullable(),
        followerCount: z.number().nullable(),
        responseRate: z.number().nullable(),
        responseTimeSeconds: z.number().nullable(),
        joinedDate: z.string().nullable(),
        lastActiveAgoSeconds: z.number().nullable(),
        vacation: z.boolean(),
        description: z.string().nullable(),
        url: z.string(),
      },
      annotations: READ_ONLY,
    },
    async ({ shopId, username }) => {
      const handle = username?.replace(/^@/, '').trim();
      if (shopId && handle) throw new ToolError('Please provide only one of `shopId` or `username`.');
      if (!shopId && !handle)
        throw new ToolError('Please provide a `shopId` or a shop `username`.');

      return cached(['shop', shopId ?? `@${handle}`], async () => {
        const softNotFound = (reason: string) => ({
          text: `ℹ️ ${reason} ${knownShopsText()}`,
          data: {
            shopId: shopId ?? '',
            name: handle ?? '',
            username: handle ?? null,
            badges: [] as string[],
            rating: null,
            productCount: null,
            followerCount: null,
            responseRate: null,
            responseTimeSeconds: null,
            joinedDate: null,
            lastActiveAgoSeconds: null,
            vacation: false,
            description: null,
            url: handle ? `${BASE_URL}/${handle}` : BASE_URL,
          },
        });
        let result: Record<string, any> | null = null;
        let description: string | null = null;
        try {
          const loaded = await loadShop(shopId, handle ?? (shopId ? resolveShopDomain(shopId) : undefined));
          result = loaded.cacheObj ? shopInfoFromCache(loaded.cacheObj) : null;
          description = loaded.description;
        } catch {
          result = null;
        }
        if (!result?.shopCore?.shopID && handle) {
          const fuzzy =
            fuzzyMatch(handle, knownShopDomains().map((k) => k.domain)) ?? undefined;
          if (fuzzy && fuzzy !== handle) {
            try {
              const loaded = await loadShop(undefined, fuzzy);
              const retryResult = loaded.cacheObj ? shopInfoFromCache(loaded.cacheObj) : null;
              if (retryResult?.shopCore?.shopID) {
                result = retryResult;
                description = loaded.description;
                const s2 = assembleShopBase(result, description);
                rememberShopDomain(s2.shopid, s2.account?.username);
                return {
                  text: `ℹ️ No shop named "${handle}" was found; showing the closest known shop "${fuzzy}".\n\n` + formatShop(s2),
                  data: {
                    shopId: String(s2.shopid),
                    name: s2.name,
                    username: s2.account?.username ?? null,
                    badges: [s2.is_official_shop ? 'Official Store' : '', s2.is_preferred_plus_seller ? 'Power Merchant' : '', s2.is_verified ? 'Verified' : ''].filter(Boolean),
                    rating: s2.rating_star ?? null,
                    productCount: s2.item_count ?? null,
                    followerCount: s2.follower_count ?? null,
                    responseRate: s2.response_rate ?? null,
                    responseTimeSeconds: s2.response_time ?? null,
                    joinedDate: s2.ctime ? new Date(s2.ctime * 1000).toISOString().slice(0, 10) : null,
                    lastActiveAgoSeconds: s2.last_active_time ? Math.max(0, Math.floor(Date.now() / 1000) - s2.last_active_time) : null,
                    vacation: Boolean(s2.vacation),
                    description: s2.description?.trim() ?? null,
                    url: `${BASE_URL}/${s2.account?.username ?? `shop/${s2.shopid}`}`,
                  },
                };
              }
            } catch {}
          }
        }
        if (!result?.shopCore?.shopID) {
          return softNotFound(`Could not read shop ${handle ?? shopId} on Tokopedia (it may not exist under that name or ID).`);
        }
        const s = assembleShopBase(result, description);
        rememberShopDomain(s.shopid, s.account?.username);
        return {
          text: formatShop(s),
          data: {
            shopId: String(s.shopid),
            name: s.name,
            username: s.account?.username ?? null,
            badges: [
              s.is_official_shop ? 'Official Store' : '',
              s.is_preferred_plus_seller ? 'Power Merchant' : '',
              s.is_verified ? 'Verified' : '',
            ].filter(Boolean),
            rating: s.rating_star ?? null,
            productCount: s.item_count ?? null,
            followerCount: s.follower_count ?? null,
            responseRate: s.response_rate ?? null,
            responseTimeSeconds: s.response_time ?? null,
            joinedDate: s.ctime ? new Date(s.ctime * 1000).toISOString().slice(0, 10) : null,
            lastActiveAgoSeconds: s.last_active_time
              ? Math.max(0, Math.floor(Date.now() / 1000) - s.last_active_time)
              : null,
            vacation: Boolean(s.vacation),
            description: s.description?.trim() ?? null,
            url: `${BASE_URL}/${s.account?.username ?? `shop/${s.shopid}`}`,
          },
        };
      });
    },
  );

  defineTool(
    'get_shop_products',
    {
      description:
        'List the products one Tokopedia shop sells, with sorting and paging. Returns names, prices, ' +
        "ratings, product IDs, URLs, and the shop's total product count with paging. Needs a signed-in session. " +
        "Use it to browse a seller's catalogue after search_products or get_shop_info.",
      inputSchema: {
        shopId: numericId('Numeric shop ID (from search_products or search_shops)'),
        page: z.number().int().min(1).default(1).describe('Page number (default: 1)'),
        limit: limitArg(20,  'results to show from the page'),
        sort: z
          .enum(['popular', 'newest', 'top_sales', 'price_low', 'price_high'])
          .default('popular')
          .describe('Sort order (default: popular)'),
      },
      outputSchema: searchShape,
      annotations: READ_ONLY,
    },
    ({ shopId, page, limit, sort }) =>
      cached(['shop-products', shopId, page, limit, sort], async () => {
        const SORT_LABELS: Record<string, string> = {
          newest: 'Terbaru',
          top_sales: 'Terlaris',
          price_low: 'Termurah',
          price_high: 'Termahal',
        };
        let domain: string;
        try {
          domain = resolveShopDomain(shopId);
        } catch {
          // Broaden: search by the numeric ID to learn the domain, then retry.
          const raw = (await captureShopSearch(shopId).catch(() => undefined)) as any;
          const found: any[] = gqlEntry<any>(raw)?.data?.aceSearchShop?.shops ?? [];
          for (const s of found) {
            rememberShopDomain(str(s.shop_id ?? s.old_shop_id), str(s.shop_domain) || undefined);
          }
          try {
            domain = resolveShopDomain(shopId);
          } catch {
            return {
              text: `ℹ️ Shop ${shopId} is not known yet, so its products cannot be listed. ${knownShopsText()} Pass a shopId from search_products or search_shops.`,
              data: { totalCount: 0, page, hasMore: false, results: [] },
            };
          }
        }
        const { shopid, collected } = await verdanzeCaptureAll(shopPageUrl(undefined, domain), {
          apiMatches: ['ShopProducts'],
          interact: async (p, got) => {
            let cacheObj = await loadPageCache(p).catch(() => null);
            for (let attempt = 0; attempt < 12 && !(cacheObj && shopInfoFromCache(cacheObj)); attempt++) {
              await p.waitForTimeout(1000);
              cacheObj = await loadPageCache(p).catch(() => cacheObj);
            }
            const result = cacheObj ? shopInfoFromCache(cacheObj) : null;
            const sid = str(result?.shopCore?.shopID);
            await clickTextElement(p, exactly('Produk'));
            await p.waitForTimeout(1500);
            const label = SORT_LABELS[sort];
            if (label) await clickTextElement(p, label).catch(() => false);
            await waitForCollected(got, (c) => c.some((x) => x.url.includes('ShopProducts')), 20000).catch(() => false);
            await p.mouse.move(683, 400);
            for (let step = 0; step < 10 && shopProductsFrom(got).length < page * limit; step++) {
              await p.mouse.wheel(0, 1200);
              await p.waitForTimeout(1200);
            }
            return { shopid: sid, collected: got };
          },
        });
        const all = shopProductsFrom(collected).map((r) => ({ ...r, shopid }));
        const items = all.slice((page - 1) * limit, page * limit);
        const totalCount = all.length;
        const structured = {
          totalCount,
          page,
          hasMore: items.length === limit && all.length >= page * limit,
          results: items.map(resultData),
        };
        if (items.length === 0) {
          return {
            text: `No products found for shop \`${shopId}\`${page > 1 ? ` on page ${page}` : ''}.`,
            data: structured,
          };
        }
        return {
          text: formatResultList(items, {
            title: `\u{1F3EA} Products from shop \`${shopId}\``,
            page,
            limit,
            totalCount,
            nomore: !structured.hasMore,
          }),
          data: structured,
        };
      }),
  );
}

/** Map collected ShopProducts responses into search result rows. */
export function shopProductsFrom(collected: Array<{ json: unknown }>): SearchResult[] {
  const seen = new Map<string, SearchResult>();
  for (const c of collected) {
    const entry = gqlEntry<any>(c.json);
    const list: any[] = entry?.data?.GetShopProduct?.data ?? [];
    for (const p of list) {
      const priceIdr = parseIdr(str(p.price?.text_idr));
      if (!p.name || priceIdr === undefined) continue;
      const beforeIdr = parseIdr(str(p.campaign?.original_price_fmt));
      const row: SearchResult = {
        itemid: num(p.parent_id ?? p.parentID ?? p.product_id),
        shopid: '',
        url: str(p.product_url).split('?')[0] || undefined,
        name: str(p.name),
        price: priceIdr * 100000,
        priceMin: priceIdr * 100000,
        priceMax: priceIdr * 100000,
        priceBeforeDiscount:
          beforeIdr && beforeIdr > priceIdr ? beforeIdr * 100000 : undefined,
        currency: 'IDR',
        ratingStar: num(p.stats?.averageRating) || undefined,
        discountPercent: num(p.campaign?.discounted_percentage) || undefined,
        sold: num(p.stats?.reviewCount) || undefined,
      };
      const key = `${row.shopid}/${row.itemid}`;
      if (!seen.has(key)) seen.set(key, row);
    }
  }
  return [...seen.values()];
}
