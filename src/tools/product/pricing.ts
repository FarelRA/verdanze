import type { PdpPriceValue, PdpProductPrice } from '../../api/types/product.js';
import { formatPriceRange } from '../../utils/format.js';

export function priceText(p: PdpPriceValue, currency: string): string {
  return formatPriceRange(p.single_value, p.range_min, p.range_max, currency);
}

/**
 * Tokopedia's headline price can already include a shop voucher (shown on the page
 * as "with voucher"), which the buyer still has to claim and qualify for. This
 * splits it back into the price anyone pays and the price with the voucher.
 * Item-level only: Tokopedia reports it for one variant, not per variant.
 */
export function voucherPrice(
  pp: PdpProductPrice,
): { price: number; withVoucher: number; code?: string } | undefined {
  const voucher = pp.final_price_info?.final_price_vouchers?.shop_voucher;
  const withVoucher = pp.price.single_value;
  if (!voucher?.voucher_discount || withVoucher < 0) return undefined;
  return {
    price: withVoucher + voucher.voucher_discount,
    withVoucher,
    code: voucher.voucher_code ?? undefined,
  };
}
