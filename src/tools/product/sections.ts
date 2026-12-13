import type { PdpAttribute, PdpShipping, PdpShop } from '../../api/types/product.js';
import { formatCount, formatPrice } from '../../utils/format.js';
import { shopBadges } from '../shop/format.js';
import { priceText } from './pricing.js';

/**
 * Real spec rows only. Tokopedia mixes in synthetic rows (stock labels) with a
 * null id, and fills blank specs with "-".
 */
export function specLines(attrs: PdpAttribute[] | null | undefined, max = 12): string[] {
  const real = (attrs ?? []).filter(
    (a) => a.id !== null && a.id !== undefined && a.value && a.value.trim() !== '-',
  );
  const lines = real.slice(0, max).map((a) => `  • ${a.name}: ${a.value}`);
  if (real.length > max) lines.push(`  • … and ${real.length - max} more specs on the product page`);
  return lines;
}

export function shippingLines(ship: PdpShipping | null | undefined, currency: string): string[] {
  if (!ship) return [];
  const lines: string[] = [];
  const from = ship.shipping_fee_info?.ship_from_location;
  if (from) lines.push(`  📍 Ships from: ${from}`);

  const fee = ship.shipping_fee_info?.price;
  if (fee) {
    // A single_value of -1 means "see the range"; a 0-0 range is free.
    if (fee.single_value >= 0)
      lines.push(`  💸 Shipping fee: ${formatPrice(fee.single_value, currency)}`);
    else if (fee.range_max > 0) lines.push(`  💸 Shipping fee: ${priceText(fee, currency)}`);
  }

  const min = ship.free_shipping?.min_spend;
  if (ship.free_shipping?.has_fss && min && min.single_value > 0) {
    lines.push(`  🚚 Free shipping on orders over ${formatPrice(min.single_value, currency)}`);
  }

  for (const ch of (ship.ungrouped_channel_infos ?? []).slice(0, 3)) {
    const edt = ch.channel_delivery_info?.edt_text;
    if (edt) lines.push(`  🕒 ${ch.name}: ${edt}`);
  }
  return lines;
}

export function sellerLines(shop: PdpShop | null | undefined): string[] {
  if (!shop) return [];

  const stats = [
    shop.rating_star ? `⭐ ${shop.rating_star.toFixed(1)}` : '',
    shop.item_count !== undefined ? `📦 ${formatCount(shop.item_count)} products` : '',
    shop.response_rate !== undefined ? `💬 ${shop.response_rate}% response` : '',
    shop.follower_count !== undefined ? `👥 ${formatCount(shop.follower_count)} followers` : '',
  ].filter(Boolean);
  return [
    `  🏪 ${shop.name}${shopBadges(shop)} · Shop ID \`${shop.shopid}\``,
    stats.length ? `  ${stats.join(' | ')}` : '',
    shop.vacation ? '  🏖 Seller is on vacation, so orders may be delayed' : '',
  ].filter(Boolean);
}
