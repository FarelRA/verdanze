import { BASE_URL } from '../../browser/config.js';
import { voucherBenefit, voucherTerms } from '../account/vouchers.js';
import type { WalletVoucher } from '../account/vouchers.js';
import { gqlEntry } from '../../api/client.js';
import type { CollectedResponse } from '../../browser/capture.js';

export interface ShopVoucher extends WalletVoucher {
  promotionid: number;
  voucher_code: string;
  is_claimed_before?: boolean;
}

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Normalize one raw merchant voucher object from a shop page payload. */
export function normalizeShopVoucher(raw: Record<string, any>): ShopVoucher | null {
  const code = str(raw.voucher_code ?? raw.voucherCode ?? raw.code ?? raw.coupon_code);
  if (!code) return null;
  const idr = (v: unknown): number | undefined => {
    const n = num(v);
    return n > 0 ? n * 100000 : undefined;
  };
  return {
    voucher_code: code,
    promotionid: num(raw.promotionid ?? raw.promotionID ?? raw.id),
    min_spend: idr(raw.min_spend ?? raw.minSpend ?? raw.minimumSpend),
    discount_value: idr(raw.discount_value ?? raw.discountValue),
    discount_percentage: num(raw.discount_percentage ?? raw.discountPercentage) || undefined,
    discount_cap: idr(raw.discount_cap ?? raw.discountCap),
    reward_percentage: num(raw.reward_percentage ?? raw.rewardPercentage) || undefined,
    reward_cap: idr(raw.reward_cap ?? raw.rewardCap),
    end_time: num(raw.end_time ?? raw.endTime ?? raw.expiry) || undefined,
    percentage_used: num(raw.percentage_used ?? raw.percentageUsed) || null,
    is_claimed_before:
      raw.is_claimed_before === true || raw.claimed === true || raw.isClaimed === true || undefined,
  };
}

/** All merchant vouchers across collected VoucherListQuery responses, de-duplicated by code. */
export function shopVouchersFrom(collected: CollectedResponse[]): ShopVoucher[] {
  const seen = new Map<string, ShopVoucher>();
  for (const c of collected) {
    if (!c.url.includes('VoucherListQuery')) continue;
    const entry = gqlEntry<any>(c.json);
    const list: any[] = entry?.data?.getPublicMerchantVoucherList?.vouchers ?? [];
    for (const raw of list) {
      const v = normalizeShopVoucher(raw ?? {});
      if (v && !seen.has(v.voucher_code)) seen.set(v.voucher_code, v);
    }
  }
  return [...seen.values()];
}

export function formatShopVouchers(shopId: string, vouchers: ShopVoucher[], domain?: string): string {
  const shopUrl = domain ? `${BASE_URL}/${domain}` : `${BASE_URL}/shop/${shopId}`;
  if (vouchers.length === 0) return `🎟 Shop \`${shopId}\` has no claimable vouchers right now.`;
  const lines = [`🎟 **Vouchers from shop \`${shopId}\`**`, ''];
  vouchers.forEach((v, i) => {
    const meta = [...voucherTerms(v), ...(v.is_claimed_before ? ['✅ claimed'] : [])];
    lines.push(
      `${i + 1}. **${voucherBenefit(v)}** | code \`${v.voucher_code}\``,
      `   ${meta.join(' | ')}`,
    );
  });
  lines.push('', `🔗 ${shopUrl}`);
  return lines.join('\n');
}
