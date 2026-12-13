import { z } from 'zod';
import {
  collectedJson,
  gqlEntry,
  verdanzeCaptureAll,
  verdanzeUrl,
} from '../../api/client.js';
import { formatCount, formatDateTime, formatPrice } from '../../utils/format.js';
import { CURRENCY } from '../../browser/config.js';
import { amount } from '../../utils/format.js';
import { limitArg, defineTool, ACCOUNT_READ } from '../shared.js';

export interface WalletVoucher {
  voucher_code?: string;
  min_spend?: number;
  discount_value?: number;
  discount_percentage?: number;
  discount_cap?: number;
  reward_percentage?: number;
  reward_cap?: number;
  reward_type?: number;
  end_time?: number;
  shop_name?: string | null;
  icon_text?: string | null;
  percentage_used?: number | null;
}

/** "Rp10.000 off" / "8% off (max Rp1.000.000)" / "8% coins cashback". */
export function voucherBenefit(v: WalletVoucher, currency: string = CURRENCY): string {
  if (v.discount_value) return `${formatPrice(v.discount_value, currency)} off`;
  if (v.discount_percentage) {
    return `${v.discount_percentage}% off${v.discount_cap ? ` (max ${formatPrice(v.discount_cap, currency)})` : ''}`;
  }
  if (v.reward_percentage) {
    return `${v.reward_percentage}% coins cashback${v.reward_cap ? ` (max ${formatCount(v.reward_cap / 100000)} coins)` : ''}`;
  }
  return 'Discount';
}

export function voucherTerms(v: WalletVoucher, currency: string = CURRENCY): string[] {
  return [
    v.min_spend ? `min. spend ${formatPrice(v.min_spend, currency)}` : 'no min. spend',
    v.end_time ? `until ${formatDateTime(v.end_time)}` : '',
    v.percentage_used ? `${v.percentage_used}% used up` : '',
  ].filter(Boolean);
}

export function formatVoucher(
  v: WalletVoucher,
  index: number,
  currency: string = CURRENCY,
): string {
  const scope = v.shop_name || v.icon_text || 'Tokopedia';
  return `${index}. **${voucherBenefit(v, currency)}** · ${scope}${v.voucher_code ? ` | \`${v.voucher_code}\`` : ''}\n   ${voucherTerms(v, currency).join(' | ')}`;
}

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Find voucher-like objects deep in a payload and normalize them. */
export function vouchersFromPayload(payload: unknown): WalletVoucher[] {
  const found: WalletVoucher[] = [];
  const walk = (v: unknown, d = 0): void => {
    if (!v || typeof v !== 'object' || d > 8) return;
    if (Array.isArray(v)) {
      for (const item of v) {
        if (item && typeof item === 'object') {
          const o = item as Record<string, any>;
          const code = str(o.voucher_code ?? o.voucherCode ?? o.code ?? o.coupon_code);
          const hasBenefit =
            num(o.discount_value ?? o.discountValue ?? o.calculated_benefit_value) > 0 ||
            num(o.discount_percentage ?? o.discountPercentage) > 0 ||
            num(o.reward_percentage ?? o.rewardPercentage) > 0;
          if ((code || o.voucher_id) && hasBenefit) {
            found.push({
              voucher_code: code,
              min_spend: num(o.min_spend ?? o.minSpend ?? o.minimumSpend) * 100000 || undefined,
              discount_value: num(o.discount_value ?? o.discountValue ?? o.calculated_benefit_value) * 100000 || undefined,
              discount_percentage: num(o.discount_percentage ?? o.discountPercentage) || undefined,
              discount_cap: num(o.discount_cap ?? o.discountCap) * 100000 || undefined,
              reward_percentage: num(o.reward_percentage ?? o.rewardPercentage) || undefined,
              reward_cap: num(o.reward_cap ?? o.rewardCap) * 100000 || undefined,
              end_time: num(o.end_time ?? o.endTime ?? o.expiry) || undefined,
              shop_name: str(o.shop_name ?? o.shopName) || null,
              percentage_used: num(o.percentage_used ?? o.percentageUsed) || null,
            });
          }
        }
        walk(item, d + 1);
      }
      return;
    }
    Object.values(v as Record<string, unknown>).forEach((x) => walk(x, d + 1));
  };
  walk(payload);
  return found;
}

export function registerGetMyVouchers(): void {
  defineTool(
    'get_my_vouchers',
    {
      description:
        'Vouchers saved in your voucher wallet: benefit, where it applies, minimum spend, expiry, and the voucher code to use at checkout.',
      inputSchema: {
        limit: limitArg(50, 20, 'vouchers'),
      },
      outputSchema: {
        vouchers: z.array(
          z.object({
            code: z.string().nullable(),
            benefit: z.string(),
            scope: z.string(),
            minSpend: z.number().nullable(),
            expiresAt: z.string().nullable(),
            percentUsed: z.number().nullable(),
          }),
        ),
      },
      annotations: ACCOUNT_READ,
    },
    async ({ limit }) => {
      // The wallet surface rides on the promo page and the cart promotion
      // data; collect both and merge what they report.
      const fromPromo = await verdanzeCaptureAll(verdanzeUrl('/promo/'), {
        apiMatches: ['graphql/'],
        interact: async (_page, got) => {
          await _page.waitForTimeout(4000);
          return got;
        },
      }).catch(() => []);
      const fromCart = await verdanzeCaptureAll(verdanzeUrl('/cart'), {
        apiMatches: ['cart_revamp_v4'],
        interact: (_page, got) =>
          collectedJson<unknown>(got, 'cart_revamp_v4', { timeoutMs: 30000 }).catch(() => undefined),
      }).catch(() => undefined);

      const seen = new Set<string>();
      const list: WalletVoucher[] = [];
      for (const v of [
        ...vouchersFromPayload(fromPromo),
        ...(fromCart ? vouchersFromPayload(gqlEntry(fromCart)) : []),
      ]) {
        const key = v.voucher_code ?? `${v.discount_value}/${v.discount_percentage}/${v.shop_name ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        list.push(v);
      }
      const shown = list.slice(0, limit);
      const voucherData = shown.map((v) => ({
        code: v.voucher_code ?? null,
        benefit: voucherBenefit(v),
        scope: v.shop_name || v.icon_text || 'Tokopedia',
        minSpend: amount(v.min_spend),
        expiresAt: v.end_time ? new Date(v.end_time * 1000).toISOString() : null,
        percentUsed: v.percentage_used ?? null,
      }));
      if (shown.length === 0) {
        return { text: '🎟 Your voucher wallet is empty.', data: { vouchers: voucherData } };
      }
      return {
        text: [`🎟 **Your vouchers** (${shown.length} shown)`, '']
          .concat(shown.map((v, i) => formatVoucher(v, i + 1)))
          .join('\n'),
        data: { vouchers: voucherData },
      };
    },
  );
}

