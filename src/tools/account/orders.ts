import { z } from 'zod';
import {
  gqlEntry,
  verdanzeCaptureAll,
  verdanzeUrl,
} from '../../api/client.js';
import { clickTextElement, exactly } from '../../browser/buttons.js';
import { waitForCollected } from '../../browser/capture.js';
import type { CollectedResponse } from '../../browser/capture.js';
import { formatPrice, truncate } from '../../utils/format.js';
import { CURRENCY } from '../../browser/config.js';
import { amount } from '../../utils/format.js';
import { limitArg, defineTool, ACCOUNT_READ } from '../shared.js';

/** "label_order_completed" -> "Order completed". Tokopedia statuses arrive human-readable already. */
export function humanizeLabel(key: string | undefined): string {
  if (!key) return 'Unknown';
  const words = key
    .replace(/^label_/, '')
    .replace(/_/g, ' ')
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export interface NormalizedItem {
  name: string;
  model_name?: string | null;
  item_id: number;
  shop_id: number;
  amount: number;
  /** Raw IDR amount x 100000, the scale formatters expect. */
  priceRaw: number;
}

export interface NormalizedShop {
  name: string;
  items: NormalizedItem[];
}

export interface NormalizedOrder {
  orderId: string;
  status: string;
  createTime?: number;
  shops: NormalizedShop[];
  /** Raw IDR total x 100000, or undefined when the payload carries none. */
  totalRaw?: number;
  raw: Record<string, any>;
}

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Parse an IDR amount that may arrive as a number or formatted string into raw IDR. */
export function idrOf(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const digits = v.replace(/[^0-9]/g, '');
    if (digits) return Number(digits);
  }
  return undefined;
}

/** Find arrays of item-like objects nested anywhere in a payload. */
export function deepFindItems(value: unknown, depth = 0): Record<string, any>[] | null {
  if (!value || typeof value !== 'object' || depth > 6) return null;
  if (Array.isArray(value)) {
    const hit = value.find(
      (v) => v && typeof v === 'object' && ('productName' in v || 'product_name' in v || 'name' in v) && ('price' in v || 'priceInt' in v || 'productPrice' in v),
    );
    if (hit) return value as Record<string, any>[];
    for (const v of value) { const r = deepFindItems(v, depth + 1); if (r) return r; }
    return null;
  }
  for (const v of Object.values(value)) {
    const r = deepFindItems(v, depth + 1);
    if (r) return r;
  }
  return null;
}

export function normalizeItem(raw: Record<string, any>): NormalizedItem {
  const idr =
    idrOf(raw.priceInt ?? raw.price ?? raw.orderPrice ?? raw.productPrice) ?? 0;
  return {
    name: str(raw.productName ?? raw.product_name ?? raw.name),
    model_name: str(raw.variantName ?? raw.model_name ?? raw.variant) || null,
    item_id: num(raw.productID ?? raw.product_id ?? raw.item_id ?? raw.id),
    shop_id: num(raw.shopID ?? raw.shop_id),
    amount: num(raw.quantity ?? raw.qty ?? raw.amount) || 1,
    priceRaw: idr * 100000,
  };
}

/** Normalize one raw order object from a GetOrderHistory payload. */
export function normalizeOrder(raw: Record<string, any>): NormalizedOrder {
  const statusText = str(raw.status ?? raw.orderStatus ?? raw.statusText);
  const shopsRaw: any[] = Array.isArray(raw.shops) ? raw.shops : [];
  const shops: NormalizedShop[] = [];
  if (shopsRaw.length) {
    for (const s of shopsRaw) {
      const items = deepFindItems(s) ?? [];
      shops.push({
        name: str(s.shopName ?? s.shop_name ?? s.name) || 'Shop',
        items: items.map(normalizeItem),
      });
    }
  } else {
    const items = deepFindItems(raw) ?? [];
    if (items.length) shops.push({ name: str(raw.shopName ?? raw.shop_name) || 'Shop', items: items.map(normalizeItem) });
  }
  const totalIdr =
    idrOf(raw.totalPrice ?? raw.grandTotal ?? raw.totalAmount ?? raw.total ?? raw.paymentAmount);
  return {
    orderId: str(raw.orderUUID ?? raw.verticalID ?? raw.orderID ?? raw.orderId ?? raw.id),
    status: humanizeLabel(statusText),
    createTime: num(raw.createTime ?? raw.createdAt) || undefined,
    shops,
    totalRaw: totalIdr !== undefined ? totalIdr * 100000 : undefined,
    raw,
  };
}

/** Orders from every GetOrderHistory response collected, de-duplicated by order ID. */
export function collectOrders(collected: CollectedResponse[]): NormalizedOrder[] {
  const seen = new Set<string>();
  const out: NormalizedOrder[] = [];
  for (const c of collected) {
    if (!c.url.includes('GetOrderHistory')) continue;
    const entry = gqlEntry<any>(c.json);
    const orders: any[] = entry?.data?.uohOrders?.orders ?? [];
    for (const raw of orders) {
      const o = normalizeOrder(raw ?? {});
      if (!o.orderId || seen.has(o.orderId)) continue;
      seen.add(o.orderId);
      out.push(o);
    }
  }
  return out;
}

export const orderSummary = (o: NormalizedOrder) => ({
  orderId: o.orderId,
  status: o.status,
  shops: o.shops.map((s) => ({
    name: s.name,
    items: s.items.map((it) => ({
      name: it.name,
      variant: it.model_name ?? null,
      quantity: it.amount,
      price: amount(it.priceRaw),
    })),
  })),
  total: amount(o.totalRaw),
});

/** "Name (variant) × 2 · Rp10.000" */
export function orderItemText(it: NormalizedItem): string {
  return (
    `${truncate(it.name, 90)}${it.model_name ? ` (${it.model_name})` : ''} × ${it.amount}` +
    (it.priceRaw ? ` · ${formatPrice(it.priceRaw, CURRENCY)}` : '')
  );
}

export function formatOrder(o: NormalizedOrder, index: number): string {
  const lines = [`${index}. **Order \`${o.orderId}\`** · ${o.status}`];
  for (const s of o.shops) {
    if (s.name) lines.push(`   🏪 ${s.name}`);
    lines.push(...s.items.map((it) => `   • ${orderItemText(it)}`));
  }
  if (o.totalRaw !== undefined) {
    lines.push(`   💰 Total: ${formatPrice(o.totalRaw, CURRENCY)}`);
  }
  return lines.join('\n');
}

/** Tokopedia order-list tab labels per parity status. */
const TAB_LABELS: Record<string, string> = {
  all: 'Semua',
  to_ship: 'Berlangsung',
  to_receive: 'Berlangsung',
  completed: 'Berhasil',
  cancelled: 'Tidak Berhasil',
};

function statusMatchesTab(status: string, tab: string): boolean {
  const s = status.toLowerCase();
  if (tab === 'to_ship') return /dikemas|diproses|menunggu penjual|dalam proses|kemas/i.test(s);
  if (tab === 'to_receive') return /dikirim|perjalanan|pengiriman|dalam perjalanan/i.test(s);
  return true;
}

export function registerGetOrders(): void {
  defineTool(
    'get_orders',
    {
      description:
        'List your Tokopedia orders: status, shop, items, and totals. Filter by tab ' +
        '(all, to_ship, to_receive, completed, cancelled). Use get_order_detail for tracking.',
      inputSchema: {
        status: z
          .enum(['all', 'to_ship', 'to_receive', 'completed', 'cancelled'])
          .default('all')
          .describe('Which purchase tab to read (default: all)'),
        limit: limitArg(30, 10, 'orders'),
      },
      outputSchema: {
        status: z.string(),
        orders: z.array(
          z.object({
            orderId: z.string(),
            status: z.string(),
            shops: z.array(
              z.object({
                name: z.string(),
                items: z.array(
                  z.object({
                    name: z.string(),
                    variant: z.string().nullable(),
                    quantity: z.number(),
                    price: z.number().nullable(),
                  }),
                ),
              }),
            ),
            total: z.number().nullable(),
          }),
        ),
      },
      annotations: ACCOUNT_READ,
    },
    async ({ status, limit }) => {
      const orders = await verdanzeCaptureAll(verdanzeUrl('/order-list'), {
        apiMatches: ['GetOrderHistory'],
        until: {
          done: (c) => collectOrders(c).length >= limit,
          timeoutMs: Math.min(45000, 10000 + limit * 1200),
          scrollPx: 1200,
        },
        interact: async (p, got) => {
          const label = TAB_LABELS[status];
          if (label && status !== 'all') {
            const baseline = got.length;
            await clickTextElement(p, exactly(label)).catch(() => false);
            await waitForCollected(got, (c) => c.length > baseline, 15000).catch(() => false);
            await p.waitForTimeout(1000);
            return got.slice(baseline);
          }
          return got;
        },
      });
      let all = collectOrders(orders);
      if (status === 'to_ship' || status === 'to_receive') {
        all = all.filter((o) => statusMatchesTab(o.status, status));
      }
      if (!all.length && status === 'all') {
        // An account with no transactions at all still answers, it does not error.
        return { text: `🧾 No orders in "${status}".`, data: { status, orders: [] } };
      }
      const shown = all.slice(0, limit);
      if (!shown.length) {
        return { text: `🧾 No orders in "${status}".`, data: { status, orders: [] } };
      }
      return {
        text: [`🧾 **Your orders** (${status}, ${shown.length} shown)`, '']
          .concat(shown.map((o, i) => formatOrder(o, i + 1)).join('\n\n'))
          .join('\n'),
        data: { status, orders: shown.map(orderSummary) },
      };
    },
  );
}
