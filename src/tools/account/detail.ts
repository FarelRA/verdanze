import { z } from 'zod';
import {
  gqlEntry,
  verdanzeCaptureAll,
  verdanzeUrl,
} from '../../api/client.js';
import { waitForCollected } from '../../browser/capture.js';
import { BASE_URL, CURRENCY } from '../../browser/config.js';
import { formatDateTime, formatPrice } from '../../utils/format.js';
import { amount } from '../../utils/format.js';
import { defineTool, ACCOUNT_READ } from '../shared.js';
import {
  collectOrders,
  deepFindItems,
  humanizeLabel,
  idrOf,
  normalizeItem,
} from './orders.js';
import type { NormalizedItem } from './orders.js';

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));

/** First string value found deep in a payload under any of `keys`. */
function deepFindString(value: unknown, keys: RegExp, depth = 0): string | undefined {
  if (!value || typeof value !== 'object' || depth > 7) return undefined;
  if (Array.isArray(value)) {
    for (const v of value) { const r = deepFindString(v, keys, depth + 1); if (r) return r; }
    return undefined;
  }
  const rec = value as Record<string, unknown>;
  for (const [k, v] of Object.entries(rec)) {
    if (keys.test(k) && (typeof v === 'string' || typeof v === 'number') && String(v).trim()) return String(v);
  }
  for (const v of Object.values(rec)) {
    const r = deepFindString(v, keys, depth + 1);
    if (r) return r;
  }
  return undefined;
}

/** First IDR amount found deep in a payload under any of `keys`. */
function deepFindIdr(value: unknown, keys: RegExp, depth = 0): number | undefined {
  if (!value || typeof value !== 'object' || depth > 7) return undefined;
  if (Array.isArray(value)) {
    for (const v of value) { const r = deepFindIdr(v, keys, depth + 1); if (r !== undefined) return r; }
    return undefined;
  }
  const rec = value as Record<string, unknown>;
  for (const [k, v] of Object.entries(rec)) {
    if (keys.test(k)) { const n = idrOf(v); if (n !== undefined) return n; }
  }
  for (const v of Object.values(rec)) {
    const r = deepFindIdr(v, keys, depth + 1);
    if (r !== undefined) return r;
  }
  return undefined;
}

interface TimelineEvent { label: string; at: string; unix?: number }
interface TrackingEvent { at: string; description: string }

/** Timeline and tracking event arrays found deep in a detail payload. */
function deepFindEvents(value: unknown, depth = 0): { timeline: TimelineEvent[]; tracking: TrackingEvent[] } {
  const timeline: TimelineEvent[] = [];
  const tracking: TrackingEvent[] = [];
  const walk = (v: unknown, d: number): void => {
    if (!v || typeof v !== 'object' || d > 7) return;
    if (Array.isArray(v)) {
      for (const item of v) walk(item, d + 1);
      return;
    }
    const rec = v as Record<string, unknown>;
    const label = str(rec.status ?? rec.label ?? rec.title ?? rec.description ?? rec.message);
    const when = rec.date ?? rec.time ?? rec.timestamp ?? rec.createdAt ?? rec.eventTime;
    const unix = typeof when === 'number' ? when : typeof when === 'string' && /^\d+$/.test(when) ? Number(when) : undefined;
    const whenText = unix ? new Date(unix * 1000).toISOString() : str(when);
    if (label && whenText && /track|resi|kirim|shipment|status|history/i.test(JSON.stringify(Object.keys(rec)))) {
      tracking.push({ at: unix ? new Date(unix * 1000).toISOString() : whenText, description: label });
    }
    if (label && whenText && /timeline|history|status/i.test(JSON.stringify(Object.keys(rec)))) {
      timeline.push({ label, at: unix ? new Date(unix * 1000).toISOString() : whenText, unix });
    }
    for (const child of Object.values(rec)) walk(child, d + 1);
  };
  walk(value, depth);
  return { timeline, tracking };
}

function collectTrackingNumbers(value: unknown, depth = 0, out = new Set<string>()): string[] {
  if (!value || typeof value !== 'object' || depth > 7) return [...out];
  if (Array.isArray(value)) {
    for (const v of value) collectTrackingNumbers(v, depth + 1, out);
    return [...out];
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (/resi|tracking.*number|awb|tracking_number/i.test(k) && typeof v === 'string' && v.trim()) out.add(v.trim());
    else collectTrackingNumbers(v, depth + 1, out);
  }
  return [...out];
}

/** Parse a "03 Nov 2026 09:42 WIB" timestamp into unix seconds. */
function parseWibDate(text: string): number | undefined {
  const iso = text.replace(/\s*WIB\s*$/i, '').trim().replace(' ', 'T') + '+07:00';
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
}

/** Order detail without the delivery address or phone number Tokopedia also returns. */
export function formatOrderDetail(detail: {
  orderId: string;
  orderSn?: string | null;
  status: string;
  items: NormalizedItem[];
  subtotal?: number | null;
  totalPaid?: number | null;
  paymentChannel?: string | null;
  timeline: TimelineEvent[];
  courier?: string | null;
  trackingNumbers: string[];
  trackingEvents: TrackingEvent[];
  rated?: boolean | null;
}): string {
  const lines = [
    `🧾 **Order \`${detail.orderId}\`**${detail.orderSn ? ` (${detail.orderSn})` : ''}`,
    `📌 Status: ${detail.status}`,
    '',
    '📦 **Items:**',
    ...detail.items.map(
      (it) =>
        `  • ${it.name}${it.model_name ? ` (${it.model_name})` : ''} × ${it.amount}` +
        (it.priceRaw ? ` · ${formatPrice(it.priceRaw, CURRENCY)}` : '') +
        (it.shop_id || it.item_id ? ` | 🔗 ${BASE_URL}/product/${it.shop_id}/${it.item_id}` : ''),
    ),
  ];
  if (detail.subtotal !== undefined && detail.subtotal !== null && detail.subtotal !== detail.totalPaid) {
    lines.push(`  Subtotal: ${formatPrice(detail.subtotal * 100000, CURRENCY)}`);
  }
  if (detail.totalPaid !== undefined && detail.totalPaid !== null) {
    lines.push(`  💰 Total paid: ${formatPrice(detail.totalPaid * 100000, CURRENCY)}`);
  }
  if (detail.paymentChannel) lines.push(`  💳 Payment: ${detail.paymentChannel}`);

  const steps = detail.timeline.filter((t) => t.label);
  if (steps.length) {
    lines.push(
      '',
      '🗓 **Timeline:**',
      ...steps.map((t) => `  ${t.label}: ${t.unix ? formatDateTime(t.unix) : t.at}`),
    );
  }

  if (detail.courier || detail.trackingNumbers.length || detail.trackingEvents.length) {
    lines.push('', '🚚 **Shipping:**');
    if (detail.courier) lines.push(`  Courier: ${detail.courier}`);
    for (const n of detail.trackingNumbers) lines.push(`  Tracking no.: ${n}`);
    for (const ev of detail.trackingEvents) {
      lines.push(`  • ${ev.at} · ${ev.description}`);
    }
  }
  if (detail.rated === false) lines.push('', '⭐ Not rated yet.');
  return lines.join('\n');
}

/** Index of the order matching `want`: exact first, then a unique partial-ID match. */
function fuzzyOrderIndex(orders: ReturnType<typeof collectOrders>, want: string): number {
  const exact = orders.findIndex((o) => o.orderId === want);
  if (exact >= 0) return exact;
  const w = want.trim().toLowerCase();
  if (w.length < 4) return -1;
  const partial = orders.findIndex(
    (o) => o.orderId.toLowerCase().includes(w) || w.includes(o.orderId.toLowerCase()),
  );
  return partial;
}

export function registerGetOrderDetail(): void {
  defineTool(
    'get_order_detail',
    {
      description:
        'One of your orders in detail: status, items, total paid, payment channel, ' +
        'timeline, courier, tracking number and latest tracking events. Your address and phone are omitted.',
      inputSchema: { orderId: z.string().min(1).describe('Order ID (from get_orders)') },
      outputSchema: {
        orderId: z.string(),
        orderSn: z.string().nullable(),
        status: z.string(),
        currency: z.string(),
        items: z.array(
          z.object({
            name: z.string(),
            variant: z.string().nullable(),
            quantity: z.number(),
            price: z.number().nullable(),
            url: z.string(),
          }),
        ),
        subtotal: z.number().nullable(),
        totalPaid: z.number().nullable(),
        paymentChannel: z.string().nullable(),
        timeline: z.array(z.object({ label: z.string(), at: z.string() })),
        courier: z.string().nullable(),
        trackingNumbers: z.array(z.string()),
        trackingEvents: z.array(z.object({ at: z.string(), description: z.string() })),
        rated: z.boolean().nullable(),
      },
      annotations: ACCOUNT_READ,
    },
    async ({ orderId }) => {
      const loaded = await verdanzeCaptureAll(verdanzeUrl('/order-list'), {
        apiMatches: ['graphql/'],
        until: {
          done: (c) => fuzzyOrderIndex(collectOrders(c), orderId) >= 0,
          timeoutMs: 45000,
          scrollPx: 1200,
        },
        interact: async (p, got) => {
          const orders = collectOrders(got);
          const idx = fuzzyOrderIndex(orders, orderId);
          if (idx < 0) {
            return { listOrder: null, collected: got, orders, fuzzyNote: '' };
          }
          const listOrder = orders[idx];
          const fuzzyNote =
            listOrder.orderId === orderId
              ? ''
              : `ℹ️ Matched order ${listOrder.orderId} for "${orderId}".\n\n`;
          const before = got.length;
          await p.locator('text=Lihat Detail Transaksi').nth(idx).click();
          await waitForCollected(got, (c) => c.length > before, 15000).catch(() => false);
          await p.waitForTimeout(1500);
          return { listOrder, collected: got, orders, fuzzyNote };
        },
      });
      const { listOrder, collected, orders: listedOrders, fuzzyNote } = loaded;
      if (!listOrder) {
        return {
          text:
            `ℹ️ Order "${orderId}" is not in your recent order list. ` +
            `Recent orders: ${listedOrders.slice(0, 10).map((o) => o.orderId).join(', ') || 'none'}. ` +
            'Use get_orders for valid IDs.',
          data: {
            orderId,
            orderSn: null,
            status: 'not found',
            currency: CURRENCY,
            items: [],
            subtotal: null,
            totalPaid: null,
            paymentChannel: null,
            timeline: [],
            courier: null,
            trackingNumbers: [],
            trackingEvents: [],
            rated: null,
          },
        };
      }
      const detailPayloads = collected
        .filter((c) => !c.url.includes('GetOrderHistory'))
        .map((c) => gqlEntry<any>(c.json));
      const detailRoot = detailPayloads.length ? detailPayloads : [listOrder.raw];

      const detailItemsRaw = detailPayloads.flatMap((p) => deepFindItems(p) ?? []);
      const items: NormalizedItem[] = (detailItemsRaw.length
        ? detailItemsRaw.map(normalizeItem)
        : listOrder.shops.flatMap((s) => s.items)
      ).filter((it) => it.name);
      const labelRows: Array<{ label: string; value: string }> = [];
      const collectLabelRows = (v: unknown, d = 0): void => {
        if (!v || typeof v !== 'object' || d > 8) return;
        if (Array.isArray(v)) { v.forEach((x) => collectLabelRows(x, d + 1)); return; }
        const rec = v as Record<string, unknown>;
        const label = str(rec.label);
        const value = str(rec.value);
        if (label && value) labelRows.push({ label, value });
        Object.values(rec).forEach((x) => collectLabelRows(x, d + 1));
      };
      detailPayloads.forEach((p) => collectLabelRows(p));
      const rowValue = (re: RegExp): string | undefined =>
        labelRows.find((r) => re.test(r.label))?.value;
      const totalRow =
        labelRows.find((r) => /^total/i.test(r.label)) ??
        labelRows.find((r) => /total.*bayar|bayar.*total/i.test(r.label));
      const totalFromRows = totalRow?.value;
      const paymentFromRows = rowValue(/metode pembayaran|payment/i);
      const dateRow = labelRows.find((r) => /tanggal|transaksi/i.test(r.label) && r.value);
      const timelineFromRows: TimelineEvent[] = dateRow
        ? [{ label: dateRow.label, at: dateRow.value, unix: parseWibDate(dateRow.value) }]
        : [];
      const totalIdr =
        (totalFromRows ? idrOf(totalFromRows) : undefined) ??
        deepFindIdr(detailRoot, /^(totalPrice|grandTotal|totalAmount|paymentTotal|totalPayable)$/i) ??
        (listOrder.totalRaw !== undefined ? listOrder.totalRaw / 100000 : undefined);
      const subtotalIdr = deepFindIdr(detailRoot, /^(subtotal|merchandiseSubtotal)$/i);
      const events = deepFindEvents(detailRoot);
      const trackingNumbers = detailPayloads.flatMap((p) => collectTrackingNumbers(p));
      const timeline = events.timeline.length ? events.timeline : timelineFromRows;
      const trackingEvents = events.tracking;
      const paymentChannel = paymentFromRows ??
        deepFindString(detailRoot, /^(paymentChannel|paymentMethod|payment_method|channelName|paymentName)$/i) ?? null;
      const courier =
        deepFindString(detailRoot, /^(courierName|courier|logisticName|shippingCourier|ekspedisi)$/i) ?? null;
      const orderSn =
        deepFindString(detailRoot, /^(invoice|invoiceNumber|orderSn|order_sn|invoiceRef)$/i) ?? null;

      const detail = {
        orderId,
        orderSn,
        status: humanizeLabel(listOrder.status),
        items,
        subtotal: subtotalIdr !== undefined ? amount(subtotalIdr * 100000) : null,
        totalPaid: totalIdr !== undefined ? amount(totalIdr * 100000) : null,
        paymentChannel,
        timeline,
        courier,
        trackingNumbers: [...new Set(trackingNumbers)],
        trackingEvents,
        rated: null as boolean | null,
      };
      return {
        text: fuzzyNote + formatOrderDetail(detail),
        data: {
          orderId,
          orderSn: detail.orderSn,
          status: detail.status,
          currency: CURRENCY,
          items: detail.items.map((it) => ({
            name: it.name,
            variant: it.model_name ?? null,
            quantity: it.amount,
            price: amount(it.priceRaw),
            url: `${BASE_URL}/product/${it.shop_id}/${it.item_id}`,
          })),
          subtotal: detail.subtotal,
          totalPaid: detail.totalPaid,
          paymentChannel: detail.paymentChannel,
          timeline: detail.timeline.map((t) => ({ label: t.label, at: t.at })),
          courier: detail.courier,
          trackingNumbers: detail.trackingNumbers,
          trackingEvents: detail.trackingEvents,
          rated: detail.rated,
        },
      };
    },
  );
}
