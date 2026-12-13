import { z } from 'zod';
import {
  VerdanzeAPIError,
  collectedJson,
  gqlEntry,
  verdanzeCaptureAll,
  verdanzeUrl,
} from '../api/client.js';
import type { CollectedResponse } from '../browser/capture.js';
import { BASE_URL, CURRENCY, TIMEZONE } from '../browser/config.js';
import { cached } from '../utils/cache.js';
import { amount, formatCount, formatDateTime, formatPrice } from '../utils/format.js';
import { limitArg, defineTool } from './shared.js';
import type { FlashSaleItem, FlashSaleSession } from '../api/types/flashsale.js';

const DEALS_API = 'DiscoveryComponentQuery';

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** One deal card from the discovery deals payload, mapped to the shared item shape. */
export function dealItem(raw: Record<string, any>): FlashSaleItem | null {
  const shop = (raw.shop ?? {}) as Record<string, any>;
  const applinkId = /product\/(\d+)/.exec(str(raw.applink))?.[1];
  const itemid =
    num(raw.product_id ?? raw.product_id_str ?? applinkId ?? raw.id ?? raw.idInt) ||
    num(raw.anchor_product_id_str) ||
    0;
  if (!itemid || !str(raw.name)) return null;
  const priceObj = raw.price && typeof raw.price === 'object' ? raw.price : {};
  const priceIdr =
    num(raw.priceInt) ||
    num(priceObj.value ?? priceObj.amount) ||
    Number(str(raw.discounted_price ?? priceObj.text ?? priceObj.fmt).replace(/[^0-9]/g, '')) ||
    0;
  const beforeIdr =
    num(raw.originalPriceInt ?? raw.slashedPriceInt) ||
    Number(str(raw.originalPrice ?? raw.original_price_fmt ?? raw.slashedPrice).replace(/[^0-9]/g, '')) ||
    0;
  return {
    itemid,
    shopid: str(shop.id ?? shop.shopID ?? raw.shop_id_str ?? raw.shop_id ?? raw.shopID),
    name: str(raw.name),
    url: str(raw.url_desktop ?? raw.url ?? raw.product_url).split('?')[0] || undefined,
    price: priceIdr * 100000,
    price_before_discount: beforeIdr > priceIdr ? beforeIdr * 100000 : undefined,
    discount: str(raw.discount) || null,
    stock: num(raw.stock) || undefined,
    flash_sale_stock: num(raw.flashSaleStock ?? raw.initialStock) || undefined,
    item_rating: raw.rating ? { rating_star: num(raw.rating) } : null,
  };
}

/** All deal cards across collected discovery responses, de-duplicated. */
export function collectDeals(collected: CollectedResponse[]): FlashSaleItem[] {
  const seen = new Map<string, FlashSaleItem>();
  for (const c of collected) {
    if (!c.url.includes(DEALS_API)) continue;
    const entry = gqlEntry<any>(c.json);
    const cards: any[] = entry?.data?.componentInfo?.data?.component?.data ?? [];
    for (const raw of cards) {
      const item = dealItem(raw ?? {});
      if (item) seen.set(`${item.shopid}/${item.itemid}`, item);
    }
  }
  return [...seen.values()];
}

/** Session info embedded in the deals payload, when the page provides it. */
export function dealSessions(payload: unknown): FlashSaleSession[] {
  const entry = gqlEntry<any>(payload);
  const info = entry?.data?.componentInfo?.data?.component?.additional_info ?? {};
  const sessions = (info.sessions ?? info.flashSaleSessions ?? []) as any[];
  return (Array.isArray(sessions) ? sessions : []).map((s) => ({
    name: str(s.name) || undefined,
    start_time: num(s.startTime ?? s.start_time),
    end_time: num(s.endTime ?? s.end_time),
    is_ongoing: s.isOngoing === true,
  }));
}

/** "7 of 600 sold": how much of the flash allocation is gone. */
export function flashStockText(it: FlashSaleItem): string {
  if (!it.flash_sale_stock || it.stock === undefined) return '';
  const sold = Math.max(0, it.flash_sale_stock - it.stock);
  const claimed = `📦 ${formatCount(sold)}/${formatCount(it.flash_sale_stock)} claimed`;
  return it.stock === 0 ? `🔥 Sold out (${claimed})` : claimed;
}

export function registerFlashSaleTools(): void {
  defineTool(
    'get_flash_sale',
    {
      description:
        "Show Tokopedia's current deals listing: the deals with " +
        'deal price, original price, discount, and product URLs. ' +
        'A higher `limit` takes longer, because deals load as the page scrolls.',
      inputSchema: { limit: limitArg(60, 20, 'deals to list') },
      outputSchema: {
        session: z
          .object({
            name: z.string().nullable(),
            ongoing: z.boolean(),
            startsAt: z.string(),
            endsAt: z.string(),
            timezone: z.string(),
          })
          .nullable(),
        upcomingStartsAt: z.array(z.string()),
        deals: z.array(
          z.object({
            itemId: z.string(),
            shopId: z.string(),
            name: z.string(),
            url: z.string(),
            price: z.number(),
            priceBeforeDiscount: z.number().nullable(),
            discount: z.string().nullable(),
            rating: z.number().nullable(),
            claimed: z.number().nullable(),
            stock: z.number().nullable(),
            totalStock: z.number().nullable(),
          }),
        ),
      },
      annotations: { readOnlyHint: true, idempotentHint: false, openWorldHint: true },
    },
    ({ limit }) =>
      cached(['flash', limit], async () => {
        const { sessions, items } = await verdanzeCaptureAll(verdanzeUrl('/discovery/deals'), {
          apiMatches: [DEALS_API],
          until: {
            done: (c) => collectDeals(c).length >= limit,
            timeoutMs: Math.min(45000, 12000 + limit * 600),
            scrollPx: 900,
          },
          interact: async (_page, got) => ({
            sessions: dealSessions(
              await collectedJson<unknown>(got, DEALS_API, { timeoutMs: 20000 }).catch(() => undefined),
            ),
            items: collectDeals(got),
          }),
        });
        if (items.length === 0) {
          throw new VerdanzeAPIError(
            'No deals loaded. There may be no active deals listing right now. If there is one, retry, since Tokopedia loads deals only as the page scrolls.',
          );
        }

        const current = sessions.find((s) => s.is_ongoing) ?? sessions[0];
        const lines: string[] = ['⚡ **Tokopedia Deals**'];
        if (current) {
          lines.push(
            `🕒 ${current.is_ongoing ? 'Now' : 'Next'}: ${formatDateTime(current.start_time, false)} to ${formatDateTime(current.end_time, false)} (${TIMEZONE})`,
          );
        }
        const upcoming = sessions.filter(
          (s) => s !== current && s.start_time > (current?.start_time ?? 0),
        );
        if (upcoming.length) {
          lines.push(
            `⏭ Upcoming: ${upcoming.map((s) => formatDateTime(s.start_time, false)).join(', ')}`,
          );
        }
        lines.push('');

        const shown = items.slice(0, limit);
        shown.forEach((it, i) => {
          const before =
            it.price_before_discount && it.price_before_discount > it.price
              ? ` ~~${formatPrice(it.price_before_discount, CURRENCY)}~~`
              : '';
          const meta = [
            it.discount ? `🏷 ${it.discount}` : '',
            flashStockText(it),
            it.item_rating?.rating_star ? `⭐ ${it.item_rating.rating_star.toFixed(1)}` : '',
            `🆔 ${it.itemid}`,
          ].filter(Boolean);
          lines.push(`${i + 1}. **${it.name}**`);
          lines.push(`   💰 ${formatPrice(it.price, CURRENCY)}${before}`);
          lines.push(`   ${meta.join(' | ')}`);
          lines.push(`   🔗 ${it.url ?? `${BASE_URL}/product/${it.shopid}/${it.itemid}`}`);
          if (i < shown.length - 1) lines.push('');
        });
        if (shown.length < limit) {
          lines.push('', `ℹ️ Only ${shown.length} deals loaded within the time budget.`);
        }

        return {
          text: lines.join('\n'),
          data: {
            session: current
              ? {
                  name: current.name ?? null,
                  ongoing: Boolean(current.is_ongoing),
                  startsAt: new Date(current.start_time * 1000).toISOString(),
                  endsAt: new Date(current.end_time * 1000).toISOString(),
                  timezone: TIMEZONE,
                }
              : null,
            upcomingStartsAt: upcoming.map((s) => new Date(s.start_time * 1000).toISOString()),
            deals: shown.map((it) => ({
              itemId: String(it.itemid),
              shopId: String(it.shopid),
              name: it.name,
              url: it.url ?? `${BASE_URL}/product/${it.shopid}/${it.itemid}`,
              price: amount(it.price) ?? 0,
              priceBeforeDiscount: amount(it.price_before_discount),
              discount: it.discount ?? null,
              rating: it.item_rating?.rating_star ?? null,
              claimed:
                it.flash_sale_stock !== undefined && it.stock !== undefined
                  ? Math.max(0, it.flash_sale_stock - it.stock)
                  : null,
              stock: it.stock ?? null,
              totalStock: it.flash_sale_stock ?? null,
            })),
          },
        };
      }),
  );
}
