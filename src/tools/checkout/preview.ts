import { formatPrice } from '../../utils/format.js';

/** Everything preview_checkout reports. Money is raw (x 100000). Nothing personal fits here. */
export interface CheckoutPreview {
  shops: Array<{
    name: string;
    items: Array<{ name: string; variant: string | null; quantity: number; price: number }>;
    shippingFee: number;
    courier: string | null;
    deliveryDays: string | null;
  }>;
  breakdown: Array<{ label: string; amount: number }>;
  /** Protection Tokopedia ticked by default, already in the total. */
  protection: { name: string; amount: number } | null;
  coinsUsed: number;
  voucher: { code: string | null; discount: number } | null;
  totalPayable: number;
  canCheckout: boolean;
}

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Parse an IDR amount that may arrive as a number or formatted string. */
function idrOf(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const digits = v.replace(/[^0-9]/g, '');
    if (digits) return Number(digits);
  }
  return undefined;
}

/**
 * Copy out the whitelisted figures from a Tokopedia checkout payload.
 * The payload also holds the buyer's address, phone, name, and payment
 * methods; none of it is read into the result.
 */
export function checkoutPreviewFrom(payload: unknown): CheckoutPreview {
  const root = (payload ?? {}) as Record<string, any>;
  const data = root?.data?.marketplace_checkout_page?.data ?? {};
  const status = root?.data?.marketplace_checkout_page?.status;

  // Shipping options are keyed by the shop group's cart_string.
  const logisticByKey = new Map<string, Record<string, any>>();
  for (const lg of data.logistic ?? []) {
    if (lg?.unique_id) logisticByKey.set(String(lg.unique_id), lg);
  }

  const shops: CheckoutPreview['shops'] = [];
  for (const group of data.group_address ?? []) {
    for (const gs of group?.group_shop ?? []) {
      const items: CheckoutPreview['shops'][number]['items'] = [];
      for (const saf of gs?.group_shop_v2_saf ?? []) {
        for (const detail of saf?.cart_details ?? []) {
          for (const raw of detail?.products ?? []) {
            const variantDetail = raw?.variant_description_detail ?? {};
            const variant =
              str(variantDetail.variant_description) ||
              str((variantDetail.variant_name ?? [])[0] ?? '') ||
              null;
            items.push({
              name: str(raw.product_name) || 'Item',
              variant,
              quantity: num(raw.product_quantity ?? raw.quantity) || 1,
              price: (idrOf(raw.product_price_data?.final_price ?? raw.product_price) ?? 0) * 100000,
            });
          }
        }
      }
      const lg = logisticByKey.get(str(gs?.cart_string));
      const selected = (lg?.shipping_options ?? []).find((o: any) => o?.is_selected) ??
        (lg?.shipping_options ?? [])[0];
      const estimation = str(gs?.shipment_information?.estimation);
      shops.push({
        name: str(gs?.group_information?.name) || 'Shop',
        items,
        shippingFee: (idrOf(selected?.sale_price ?? selected?.normal_price) ?? 0) * 100000,
        courier: str(selected?.name) || null,
        deliveryDays: estimation || null,
      });
    }
  }

  const components = data.price_summary?.price_component ?? [];
  const breakdown = components.map((c: any) => ({
    label: str(c.text),
    amount: (idrOf(c.final_price) ?? 0) * 100000,
  }));
  const protectionRow = components.find((c: any) =>
    /proteksi|protection|asuransi/i.test(str(c.text)),
  );
  const protection = protectionRow
    ? {
        name: str(protectionRow.text)
          .replace(/^Total\s+/i, '')
          .replace(/\s*\(\d+[^)]*\)\s*$/, '')
          .trim(),
        amount: (idrOf(protectionRow.final_price) ?? 0) * 100000,
      }
    : null;

  const promo = data.promo ?? {};
  const discountIdr = idrOf(promo.total_discount_amount) ?? 0;
  const voucherCode = str(promo.attempted_voucher_code);
  const coinsUsed = data.bonus?.show ? num(data.bonus?.amount) : 0;

  return {
    shops,
    breakdown,
    protection,
    coinsUsed,
    voucher: discountIdr > 0 ? { code: voucherCode || null, discount: discountIdr * 100000 } : null,
    totalPayable: (idrOf(data.price_summary?.grand_total?.price) ?? 0) * 100000,
    canCheckout: status === 'OK' && !(data.errors?.length) && !data.error_code,
  };
}

const signed = (raw: number, currency: string): string =>
  raw < 0 ? `-${formatPrice(-raw, currency)}` : formatPrice(raw, currency);

export function formatCheckoutPreview(p: CheckoutPreview, currency: string): string {
  const lines = ['🧾 **Checkout preview**', ''];
  for (const shop of p.shops) {
    lines.push(`🏪 **${shop.name}**`);
    for (const it of shop.items) {
      const lineTotal =
        it.quantity > 1 ? ` = ${formatPrice(it.price * it.quantity, currency)}` : '';
      lines.push(
        `  • ${it.name}${it.variant ? ` (${it.variant})` : ''}: ${it.quantity} × ${formatPrice(it.price, currency)}${lineTotal}`,
      );
    }
    const courier = [shop.courier, shop.deliveryDays].filter(Boolean).join(', ');
    lines.push(
      `  🚚 Shipping${courier ? ` (${courier})` : ''}: ${formatPrice(shop.shippingFee, currency)}`,
      '',
    );
  }
  lines.push('💰 **Price breakdown**');
  for (const b of p.breakdown) lines.push(`  ${b.label}: ${signed(b.amount, currency)}`);
  lines.push(`  **Total payable: ${formatPrice(p.totalPayable, currency)}**`, '');

  if (p.voucher) {
    lines.push(
      `🎟 Voucher applied${p.voucher.code ? ` (\`${p.voucher.code}\`)` : ''}: -${formatPrice(p.voucher.discount, currency)}`,
    );
  }
  lines.push(p.coinsUsed ? `🪙 ${p.coinsUsed} Tokopedia Coins applied` : '🪙 No Tokopedia Coins applied');
  if (p.protection) {
    lines.push(
      `⚠️ Tokopedia pre-ticks damage protection ("${p.protection.name}", ${formatPrice(p.protection.amount, currency)}) ` +
        'on its checkout page, and the total above includes it. Untick it there if you do not want it.',
    );
  }
  if (!p.canCheckout) {
    lines.push('⚠️ Tokopedia would not accept this order as it stands; its checkout page says why.');
  }
  lines.push(
    '',
    'Shipping uses your saved default address and courier. Nothing was ordered or paid.',
  );
  return lines.join('\n');
}
