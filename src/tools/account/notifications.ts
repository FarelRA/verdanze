import { z } from 'zod';
import {
  VerdanzeAPIError,
  checkVerdanzeJson,
  gqlEntry,
  verdanzeCaptureAll,
  verdanzeUrl,
} from '../../api/client.js';
import { clickTextElement, exactly } from '../../browser/buttons.js';
import { waitForCollected } from '../../browser/capture.js';
import type { Page } from 'playwright-core';
import { BASE_URL } from '../../browser/config.js';
import { formatDateTime } from '../../utils/format.js';
import { limitArg, defineTool, ACCOUNT_READ } from '../shared.js';

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));

export interface NormalizedNotification {
  title: string;
  body: string;
  unix?: number;
  dateText?: string;
  orderId?: string;
  typeText: string;
}

const DETAIL_API = 'NotifcenterDetail';

/**
 * Runs in the page. Centre point of the middle header icon slot (cart,
 * bell, mail) by geometry: header icons are plain divs at the top right
 * with no accessible label. The panel only opens for a real mouse click
 * at that point, not a scripted element click. Top-level on purpose,
 * same serialization rule.
 */
function bellIconPoint(): { x: number; y: number } | null {
  const w = window.innerWidth;
  const icons = Array.from(document.querySelectorAll('div'))
    .filter((e) => {
      const r = e.getBoundingClientRect();
      return r.width >= 36 && r.width <= 48 && r.height >= 52 && r.height <= 64 && r.y < 90 && r.x > w * 0.6;
    })
    .sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x);
  const bell = icons[1] ?? icons.at(-1);
  if (!bell) return null;
  const r = bell.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

/**
 * Runs in the page. Clicks the first element whose whole trimmed text is
 * `label`. The panel tabs are plain divs/spans, which the button matcher
 * does not search. Top-level on purpose, same serialization rule.
 */
function clickByExactText(label: string): boolean {
  const el = Array.from(document.querySelectorAll('a, button, div, span, [role="tab"]')).find(
    (e) => (e.textContent || '').trim() === label,
  ) as HTMLElement | undefined;
  if (!el) return false;
  el.click();
  return true;
}

/** Open the notifications panel from the header bell. */
async function openNotificationsPanel(page: Page): Promise<boolean> {
  const byLabel = await page
    .locator('[aria-label*="otifikasi" i], [title*="otifikasi" i]')
    .first()
    .click({ timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  if (byLabel) return true;
  if (await clickTextElement(page, 'notif').catch(() => false)) return true;
  const point = await page.evaluate(bellIconPoint).catch(() => null);
  if (!point) return false;
  await page.mouse.click(point.x, point.y);
  return true;
}

export function normalizeNotification(raw: Record<string, any>): NormalizedNotification {
  const titleObj = raw.title && typeof raw.title === 'object' ? raw.title : null;
  const title =
    str(titleObj?.text ?? raw.title ?? raw.subject ?? raw.headline) || str(raw.notificationTitle);
  const body = str(
    raw.body ?? raw.short_description ?? raw.content ?? raw.message ?? raw.description ?? raw.snippet,
  );
  const whenRaw =
    raw.time ?? raw.date ?? raw.createdAt ?? raw.timestamp ?? raw.createTime ?? raw.create_time ?? raw.created_at;
  const unix =
    typeof whenRaw === 'number'
      ? whenRaw > 1e12
        ? Math.floor(whenRaw / 1000)
        : whenRaw
      : /^\d+$/.test(str(whenRaw))
        ? Number(whenRaw)
        : undefined;
  const orderId =
    str(raw.orderID ?? raw.orderId ?? raw.order_id ?? raw.transactionID ?? raw.invoice) || undefined;
  const typeText = str(raw.type ?? raw.category ?? raw.notificationType ?? raw.kind ?? raw.group);
  return { title, body, unix, dateText: unix ? undefined : str(whenRaw) || undefined, orderId, typeText };
}

function matchesCategory(n: NormalizedNotification, category: string): boolean {
  const t = `${n.typeText} ${n.title} ${n.body}`.toLowerCase();
  if (category === 'order') return /order|transaksi|pesanan|pengiriman|paket|invoice/i.test(t);
  if (category === 'promotion') return /promo|diskon|voucher|kupon|sale/i.test(t);
  return !/order|transaksi|pesanan|promo|diskon|voucher/i.test(t);
}

export function formatNotification(n: NormalizedNotification, index: number): string {
  const when = n.unix ? formatDateTime(n.unix) : (n.dateText ?? '');
  const order = n.orderId ? ` | order \`${n.orderId}\`` : '';
  const link = n.orderId ? ` | 🔗 ${BASE_URL}/order-list` : '';
  return `${index}. ${n.title ? `**${n.title}**` : ''}${when ? ` (${when})` : ''}${order}${link}\n   ${n.body}`;
}

const TAB_LABELS: Record<string, string> = {
  order: 'Transaksi',
  promotion: 'Update',
  tokopedia: 'Update',
};

export function registerGetNotifications(): void {
  defineTool(
    'get_notifications',
    {
      description:
        'Your Tokopedia notifications: transaction updates, promotions, or account news.',
      inputSchema: {
        category: z
          .enum(['order', 'promotion', 'tokopedia'])
          .default('order')
          .describe('Notification tab (default: order)'),
        limit: limitArg(10,  'notifications'),
      },
      outputSchema: {
        category: z.string(),
        notifications: z.array(
          z.object({
            title: z.string(),
            body: z.string(),
            date: z.string().nullable(),
            orderId: z.string().nullable(),
            orderUrl: z.string().nullable(),
          }),
        ),
      },
      annotations: ACCOUNT_READ,
    },
    async ({ category, limit }) => {
      const payload = await verdanzeCaptureAll(verdanzeUrl('/'), {
        apiMatches: [DETAIL_API],
        interact: async (page, got) => {
          if (!(await openNotificationsPanel(page))) {
            throw new VerdanzeAPIError('Could not open the notifications panel. Retry in a moment.');
          }
          await page.waitForTimeout(2000);
          const label = TAB_LABELS[category];
          const before = got.filter((c) => c.url.includes(DETAIL_API)).length;
          if (label) {
            const byButton = await clickTextElement(page, exactly(label)).catch(() => false);
            if (!byButton) await page.evaluate(clickByExactText, label).catch(() => false);
          }
          await waitForCollected(
            got,
            (c) => c.filter((x) => x.url.includes(DETAIL_API)).length > before,
            12000,
          ).catch(() => false);
          // The panel's first detail payload is its empty default tab; the
          // tab the caller asked for answers with a later payload. Keep
          // every payload so an empty requested tab can fall back to
          // notifications from the other tabs instead of failing.
          const hits = got.filter((c) => c.url.includes(DETAIL_API));
          const latest = hits.at(-1);
          if (latest) await checkVerdanzeJson(latest.json, DETAIL_API);
          return {
            latest: latest?.json ?? { data: { notifcenter_detail: { list: [] } } },
            allJsons: hits.map((h) => h.json),
            loaded: Boolean(latest),
          };
        },
      });
      const entry = gqlEntry<any>(payload.latest);
      const rawItems: any[] = entry?.data?.notifcenter_detail?.list ?? [];
      const all = rawItems.map((r) => normalizeNotification(r ?? {}));
      const filtered = all.filter((n) => matchesCategory(n, category));
      let crossTab = false;
      let shown: NormalizedNotification[];
      if (filtered.length) {
        shown = filtered.slice(0, limit);
      } else {
        // Broaden: gather items from every detail payload the panel fired
        // (both tabs) rather than answering empty.
        const seen = new Set<string>();
        const pooled: NormalizedNotification[] = [];
        for (const j of payload.allJsons) {
          const list: any[] = gqlEntry<any>(j)?.data?.notifcenter_detail?.list ?? [];
          for (const r of list) {
            const n = normalizeNotification(r ?? {});
            const key = `${n.title}|${n.body}|${n.unix ?? n.dateText ?? ''}`;
            if (!seen.has(key)) { seen.add(key); pooled.push(n); }
          }
        }
        crossTab = pooled.length > 0;
        shown = (crossTab ? pooled : all).slice(0, limit);
      }
      const notificationData = shown.map((n) => ({
        title: n.title,
        body: n.body,
        date: n.unix ? new Date(n.unix * 1000).toISOString() : (n.dateText ?? null),
        orderId: n.orderId ?? null,
        orderUrl: n.orderId ? `${BASE_URL}/order-list` : null,
      }));
      const notes: string[] = [];
      if (!payload.loaded) notes.push('Tokopedia returned no notification payload; the list may be empty.');
      if (crossTab) notes.push(`No ${category} notifications; showing recent notifications from the other tabs.`);
      const noteText = notes.length ? `${notes.map((n) => `ℹ️ ${n}`).join('\n')}\n\n` : '';
      if (shown.length === 0) {
        return {
          text: `${noteText}🔔 No ${category} notifications.`,
          data: { category, notifications: notificationData },
        };
      }
      return {
        text:
          noteText +
          [`🔔 **${category.charAt(0).toUpperCase() + category.slice(1)} notifications**`, '']
            .concat(shown.map((n, i) => formatNotification(n, i + 1)))
            .join('\n'),
        data: { category, notifications: notificationData },
      };
    },
  );
}
