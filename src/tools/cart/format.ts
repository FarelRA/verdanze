import type { PdpModel, PdpResponse } from '../../api/types/product.js';
import { BASE_URL, CURRENCY } from '../../browser/config.js';
import { amount, formatPrice } from '../../utils/format.js';
import type { CartBlock } from './types.js';

export function summarizeCart(blocks: CartBlock[], fallbackCurrency: string) {
  const items = blocks.flatMap((b) => b.items ?? []);
  // A cart is priced in one storefront currency; the first line that names
  // one decides it, ahead of the region default.
  const currency = items.find((it) => it.currency)?.currency || fallbackCurrency;
  const shops = blocks
    .filter((b) => b.items?.length)
    .map((b) => ({
      shopId: b.shops?.[0]?.shopid ? String(b.shops[0].shopid) : null,
      name: b.shops?.[0]?.shopname ?? `Shop ${b.shops?.[0]?.shopid ?? '?'}`,
      items: (b.items ?? []).map((it) => ({
        itemId: String(it.itemid),
        modelId: it.modelid ? String(it.modelid) : null,
        name: it.name,
        variant: it.model_name ?? null,
        quantity: it.quantity,
        unitPrice: amount(it.price) ?? 0,
        lineTotal: amount(it.price * it.quantity) ?? 0,
        priceBeforeDiscount:
          it.price_before_discount && it.price_before_discount > it.price
            ? amount(it.price_before_discount)
            : null,
        ticked: Boolean(it.checkout),
        url: `${BASE_URL}/product/${it.shopid}/${it.itemid}`,
      })),
    }));
  const subtotalRaw = items.reduce((sum, it) => sum + it.price * it.quantity, 0);
  return {
    currency,
    itemCount: items.reduce((sum, it) => sum + it.quantity, 0),
    subtotal: amount(subtotalRaw) ?? 0,
    shops,
  };
}

export function formatCart(blocks: CartBlock[], fallbackCurrency: string): string {
  const groups = blocks.filter((b) => b.items?.length);
  if (groups.length === 0) return '🛒 Your Tokopedia cart is empty.';

  const summary = summarizeCart(blocks, fallbackCurrency);
  const { currency } = summary;
  const lines: string[] = [];
  for (const b of groups) {
    lines.push(`🏪 **${b.shops?.[0]?.shopname ?? `Shop ${b.shops?.[0]?.shopid ?? '?'}`}**`);
    for (const it of b.items ?? []) {
      const variant = it.model_name ? ` (${it.model_name})` : '';
      const before =
        it.price_before_discount && it.price_before_discount > it.price
          ? ` ~~${formatPrice(it.price_before_discount, currency)}~~`
          : '';
      const detail = [
        `${it.quantity} × ${formatPrice(it.price, currency)}${before}${it.quantity > 1 ? ` = ${formatPrice(it.price * it.quantity, currency)}` : ''}`,
        ...(it.modelid ? [`model_id: \`${it.modelid}\``] : []),
        ...(it.checkout ? ['☑ ticked for checkout'] : []),
        `🔗 ${BASE_URL}/product/${it.shopid}/${it.itemid}`,
      ];
      lines.push(`  • ${it.name}${variant}`, `    ${detail.join(' | ')}`);
    }
    lines.push('');
  }
  lines.unshift(
    `🛒 **Tokopedia Cart**: ${summary.itemCount} item${summary.itemCount === 1 ? '' : 's'}, ${formatPrice(summary.subtotal * 100000, currency)} before vouchers & shipping`,
    '',
  );
  return lines.join('\n').trim();
}

/**
 * What add_to_cart reports once Tokopedia has confirmed the add. It runs after the
 * item is in the cart, so it must not throw on a field Tokopedia left out: a failed
 * call here would be retried and add the item twice.
 */
export function formatAdded(
  data: PdpResponse['data'],
  model: PdpModel | undefined,
  quantity: number,
  productUrl: string,
  sentBody: string | null,
): string {
  const item = data?.item;
  // Belt and braces: confirm the page sent the variant we meant.
  const sentModel = /"(?:modelid|sku_id|tts_sku_id|product_id)"\s*:\s*"?(\d+)/i.exec(sentBody ?? '')?.[1];
  const price = model?.price ?? data?.product_price?.price?.single_value;
  return [
    '✅ Added to your Tokopedia cart.',
    `📦 ${item?.title ?? 'Item'}${model?.name ? ` (${model.name})` : ''}`,
    `🔢 Quantity: ${quantity}${price !== undefined ? ` × ${formatPrice(price, item?.currency || CURRENCY)}${quantity > 1 ? ` = ${formatPrice(price * quantity, item?.currency || CURRENCY)}` : ''}` : ''}`,
    `🔗 ${productUrl}`,
    '',
    'No checkout or payment was performed.',
    ...(model && sentModel && sentModel !== String(model.model_id)
      ? [`⚠️ Tokopedia recorded model_id ${sentModel}, not ${model.model_id}. Check your cart.`]
      : []),
  ].join('\n');
}
