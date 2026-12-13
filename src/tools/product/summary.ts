import { z } from 'zod';
import type { PdpItem, PdpResponse, PdpTierVariation } from '../../api/types/product.js';
import { BASE_URL, CURRENCY } from '../../browser/config.js';
import {
  amount,
  asNumber,
  asText,
  formatCount,
  formatPrice,
  truncate,
} from '../../utils/format.js';
import { voucherPrice } from './pricing.js';
import { sellerLines, shippingLines, specLines } from './sections.js';

/**
 * The listing's real variation axes. Single-SKU listings can carry a placeholder
 * tier whose only option is "" (issue #57), which is nothing a buyer can pick.
 */
export function optionTiers(item: PdpItem): PdpTierVariation[] {
  return (item.tier_variations ?? []).filter((t) => t.options?.some((o) => o.trim()));
}

export const productShape = {
  shopId: z.string(),
  itemId: z.string(),
  url: z.string(),
  title: z.string(),
  currency: z.string().describe('ISO code, e.g. IDR'),
  price: z.number().describe('Current price before any voucher; the lowest when variants differ'),
  priceMax: z.number().nullable().describe('Highest variant price, when variants differ'),
  priceBeforeDiscount: z.number().nullable(),
  discountPercent: z.number().nullable(),
  priceWithVoucher: z.number().nullable().describe('Price with the shop voucher Tokopedia advertises'),
  voucherCode: z.string().nullable(),
  rating: z.number().nullable().describe('Average stars, 0-5'),
  ratingCount: z.number().nullable(),
  sold: z.string().nullable().describe('Units sold as Tokopedia displays it, e.g. "1,2rb"'),
  stock: z.number().nullable(),
  brand: z.string().nullable(),
  condition: z.enum(['new', 'used', 'unknown']),
  categories: z.array(z.string()),
  variantCount: z.number(),
  shopName: z.string().nullable(),
  shopRating: z.number().nullable(),
  location: z.string().nullable().describe('Seller location as listed on the product page'),
  officialShop: z.boolean(),
  shipsFrom: z.string().nullable(),
  shippingFee: z.number().nullable().describe('Lowest shipping fee to the saved address'),
  freeShipping: z.boolean(),
};

/** The facts of a listing, normalised: what the text is rendered from and compare_products reads. */
export function summarizeProduct(data: NonNullable<PdpResponse['data']>): ProductSummary {
  const { item, product_price: pp, product_review: review, shop_detailed: shop } = data;
  const voucher = voucherPrice(pp);
  // Same rule as formatPriceRange: a range is two distinct, real bounds.
  const { single_value, range_min, range_max } = pp.price;
  const ranged = !voucher && range_min >= 0 && range_max > range_min;
  const price = amount(ranged ? range_min : (voucher?.price ?? single_value)) ?? 0;
  const before = amount(pp.price_before_discount?.single_value);
  const fee = data.product_shipping?.shipping_fee_info?.price;
  return {
    shopId: String(item.shop_id),
    itemId: String(item.item_id),
    url: `${BASE_URL}/product/${item.shop_id}/${item.item_id}`,
    title: asText(item.title) ?? '',
    // Fall back to the storefront currency (IDR) when a payload omits it.
    currency: asText(item.currency) ?? CURRENCY,
    price,
    priceMax: ranged ? amount(range_max) : null,
    priceBeforeDiscount: before !== null && before > price ? before : null,
    discountPercent:
      before !== null && before > price ? Math.round((1 - price / before) * 100) : null,
    priceWithVoucher: amount(voucher?.withVoucher),
    voucherCode: asText(voucher?.code),
    rating: asNumber(item.item_rating?.rating_star),
    ratingCount: asNumber(review?.total_rating_count) ?? asNumber(review?.cmt_count),
    sold:
      asText(review?.sold_count_display) ??
      asText(review?.historical_sold_display) ??
      asText(review?.global_sold_display) ??
      (item.historical_sold ? formatCount(item.historical_sold) : null),
    stock: asNumber(item.stock) ?? asNumber(item.normal_stock),
    brand: asText(item.brand),
    condition: item.condition === 1 ? 'new' : item.condition ? 'used' : 'unknown',
    categories: (item.categories ?? []).flatMap((c) => asText(c.display_name) ?? []),
    variantCount: optionTiers(item).length ? (item.models?.length ?? 0) : 0,
    shopName: asText(shop?.name),
    shopRating: asNumber(shop?.rating_star),
    location: asText(item.shop_location),
    officialShop: Boolean(shop?.is_official_shop ?? item.is_official_shop),
    shipsFrom: asText(data.product_shipping?.shipping_fee_info?.ship_from_location),
    shippingFee: fee ? (amount(fee.single_value) ?? amount(fee.range_min)) : null,
    freeShipping: Boolean(item.is_free_shipping),
  };
}

export const CONDITION_LABEL = { new: 'New', used: 'Used', unknown: 'Unknown' } as const;

export function formatProduct(data: NonNullable<PdpResponse['data']>, p: ProductSummary): string {
  const { item } = data;
  const money = (n: number): string => formatPrice(n * 100000, p.currency);
  const price = p.priceMax === null ? money(p.price) : `${money(p.price)} to ${money(p.priceMax)}`;
  const lines: string[] = [
    `📦 **${p.title}**`,
    '',
    `💰 **Price:** ${price}` +
      (p.priceBeforeDiscount !== null
        ? ` ~~${money(p.priceBeforeDiscount)}~~ (-${p.discountPercent}%)`
        : ''),
    p.priceWithVoucher !== null
      ? `🎟 **With shop voucher:** ${money(p.priceWithVoucher)}` +
        (p.voucherCode ? ` (code \`${p.voucherCode}\`)` : '')
      : '',
    '',
    `📊 **Stats:**`,
    `  ⭐ Rating: ${p.rating ? p.rating.toFixed(2) : 'N/A'}${p.ratingCount ? ` (${formatCount(p.ratingCount)} reviews)` : ''}`,
    p.sold ? `  ✅ Sold: ${p.sold}` : '',
    '',
    `📋 **Details:**`,
    p.brand ? `  🏷 Brand: ${p.brand}` : '',
    `  🆕 Condition: ${CONDITION_LABEL[p.condition]}`,
    p.categories.length ? `  🗂 Category: ${p.categories.join(' › ')}` : '',
    p.stock !== null ? `  📦 Stock: ${formatCount(p.stock)}` : '',
    p.freeShipping ? `  🚚 Free shipping` : '',
    `  📍 Location: ${item.shop_location || 'N/A'}`,
    `  🆔 Item ID: \`${p.itemId}\` | Shop ID: \`${p.shopId}\``,
  ].filter((l) => l !== '');

  const specs = specLines(data.product_attributes?.attrs);
  if (specs.length) lines.push('', '🧾 **Specs:**', ...specs);
  const shipping = shippingLines(data.product_shipping, p.currency);
  if (shipping.length) lines.push('', '🚚 **Shipping:**', ...shipping);
  const seller = sellerLines(data.shop_detailed);
  if (seller.length) lines.push('', '🏪 **Seller:**', ...seller);
  if (item.models && item.models.length > 1) {
    lines.push(
      '',
      `🎚 ${item.models.length} variants. Use get_product_variants for per-variant prices.`,
    );
  }
  if (item.description) {
    const description = item.description.replace(/\n+/g, ' ').trim();
    lines.push('', '📝 **Description:**', truncate(description, 400));
    if (description.length > 400) {
      lines.push('(Description truncated here. Read the full text on the product page.)');
    }
  }
  lines.push('', `🔗 ${p.url}`);
  return lines.join('\n');
}

export type ProductSummary = z.infer<z.ZodObject<typeof productShape>>;
