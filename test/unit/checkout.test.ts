import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkoutPreviewFrom, formatCheckoutPreview } from '../../src/tools/checkout/preview.js';
import { lineKey, linesToPreview, linesToPreviewPartial, togglesFor } from '../../src/tools/checkout/ticks.js';
import { cartLine, PERSONAL } from '../helpers/fixtures.js';

test('linesToPreview: picks the asked-for lines and refuses anything not in the cart', () => {
  const hub = cartLine({ itemid: '1', shopid: '10', modelid: '100', name: 'Hub' });
  const red = cartLine({ itemid: '2', shopid: '20', modelid: '200', name: 'Shirt', model_name: 'Red' });
  const blue = cartLine({ itemid: '2', shopid: '20', modelid: '201', name: 'Shirt', model_name: 'Blue' });
  const lines = [hub, red, blue];
  assert.deepEqual(linesToPreview(lines, [{ shopId: '10', itemId: '1' }]), [hub]);
  assert.deepEqual(linesToPreview(lines, [{ shopId: '20', itemId: '2', modelId: '201' }]), [blue]);
  assert.throws(() => linesToPreview(lines, [{ shopId: '99', itemId: '1' }]), /not in your cart/);
  assert.throws(() => linesToPreview(lines, [{ shopId: '20', itemId: '2' }]), /2 variants/);
  assert.throws(() => linesToPreview(lines, 'selected'), /No cart lines are ticked/);
  assert.deepEqual(linesToPreview([hub, { ...red, checkout: true }], 'selected'), [
    { ...red, checkout: true },
  ]);
});

test('togglesFor: ticks the wanted lines and unticks the rest', () => {
  const a = cartLine({ itemid: '1', checkout: true });
  const b = cartLine({ itemid: '2', checkout: false });
  const c = cartLine({ itemid: '3', checkout: true });
  assert.deepEqual(togglesFor([a, b, c], new Set([lineKey(b), lineKey(c)])), [a, b]);
  assert.deepEqual(togglesFor([a, b, c], new Set([lineKey(a), lineKey(c)])), []);
});

/** A marketplace_checkout_page payload in the live Tokopedia shape, personal data planted. */
export function fakeCheckoutPayload() {
  const product = (name: string, price: number, qty: number, variant?: string) => ({
    product_name: name,
    product_price: price,
    product_quantity: qty,
    ...(variant ? { variant_description_detail: { variant_description: variant } } : {}),
  });
  const groupShop = (key: string, shopName: string, products: object[]) => ({
    cart_string: key,
    group_information: { name: shopName },
    shipment_information: { estimation: '2-3 hari' },
    group_shop_v2_saf: [
      { cart_details: [{ products }] },
    ],
  });
  return {
    data: {
      marketplace_checkout_page: {
        status: 'OK',
        data: {
          errors: [],
          error_code: 0,
          group_address: [
            {
              user_address: {
                address_id: PERSONAL[6],
                receiver_name: PERSONAL[0],
                phone: PERSONAL[1],
                address: PERSONAL[2],
                district_name: PERSONAL[3],
                postal_code: PERSONAL[4],
              },
              group_shop: [
                groupShop('shop-a-0-wh-1', 'UGREEN Official Store', [
                  product('UGREEN USB HUB', 239000000, 1, '5IN1'),
                ]),
                groupShop('shop-b-0-wh-2', 'Toko B', [product('Kabel Data', 50000, 2)]),
              ],
            },
          ],
          logistic: [
            {
              unique_id: 'shop-a-0-wh-1',
              shipping_options: [
                { name: 'Hemat Kargo', sale_price: 3500, normal_price: 10000, is_selected: true },
                { name: 'Reguler', sale_price: 10000, normal_price: 10000, is_selected: false },
              ],
            },
            {
              unique_id: 'shop-b-0-wh-2',
              shipping_options: [
                { name: 'Standard', sale_price: 0, normal_price: 9000, is_selected: true },
              ],
            },
          ],
          price_summary: {
            grand_total: { text: 'Total Tagihan', price: 402430 },
            price_component: [
              { text: 'Total Harga (3 Barang)', final_price: 399000 },
              { text: 'Total Ongkos Kirim', final_price: 3500 },
              { text: 'Total Biaya Proteksi (1 Polis)', final_price: 2430 },
              { text: 'Biaya Jasa Aplikasi (Diskon)', final_price: 0 },
              { text: 'Diskon', final_price: -2500 },
            ],
          },
          promo: { attempted_voucher_code: 'HEMAT10', total_discount_amount: 0, total_shipping_discount: 6500 },
          bonus: { show: false, amount: 0 },
          payment_widget: {
            gateway_list: [{ fee_details: [{ title: PERSONAL[7], amount: 0 }] }],
          },
        },
      },
    },
  };
}

test('checkoutPreviewFrom: totals, per-shop shipping, breakdown and protection', () => {
  const p = checkoutPreviewFrom(fakeCheckoutPayload());
  assert.equal(p.totalPayable, 402430 * 100000);
  assert.equal(p.shops.length, 2);
  assert.equal(p.shops[0].name, 'UGREEN Official Store');
  assert.equal(p.shops[0].shippingFee, 3500 * 100000);
  assert.equal(p.shops[0].courier, 'Hemat Kargo');
  assert.equal(p.shops[0].deliveryDays, '2-3 hari');
  assert.deepEqual(p.shops[0].items, [
    { name: 'UGREEN USB HUB', variant: '5IN1', quantity: 1, price: 239000000 * 100000 },
  ]);
  assert.deepEqual(p.shops[1].items, [
    { name: 'Kabel Data', variant: null, quantity: 2, price: 50000 * 100000 },
  ]);
  assert.deepEqual(p.protection, { name: 'Biaya Proteksi', amount: 2430 * 100000 });
  assert.deepEqual(p.breakdown, [
    { label: 'Total Harga (3 Barang)', amount: 399000 * 100000 },
    { label: 'Total Ongkos Kirim', amount: 3500 * 100000 },
    { label: 'Total Biaya Proteksi (1 Polis)', amount: 2430 * 100000 },
    { label: 'Biaya Jasa Aplikasi (Diskon)', amount: 0 },
    { label: 'Diskon', amount: -2500 * 100000 },
  ]);
  assert.equal(p.coinsUsed, 0);
  assert.equal(p.voucher, null);
  assert.equal(p.canCheckout, true);
  const json = JSON.stringify(p);
  for (const s of PERSONAL) assert.ok(!json.includes(s), `preview data leaks "${s}"`);
});

test('checkoutPreviewFrom: voucher discount, bonus coins and a refused checkout', () => {
  const payload = fakeCheckoutPayload();
  const inner = payload.data.marketplace_checkout_page;
  inner.status = 'ERROR';
  inner.data.promo.total_discount_amount = 15000;
  inner.data.bonus = { show: true, amount: 50 };
  const p = checkoutPreviewFrom(payload);
  assert.deepEqual(p.voucher, { code: 'HEMAT10', discount: 15000 * 100000 });
  assert.equal(p.coinsUsed, 50);
  assert.equal(p.canCheckout, false);
  const out = formatCheckoutPreview(p, 'IDR');
  assert.ok(out.includes('🎟 Voucher applied (`HEMAT10`): -Rp15.000'));
  assert.ok(out.includes('🪙 50 Tokopedia Coins applied'));
  assert.ok(out.includes('would not accept this order'));
});

test('formatCheckoutPreview: the figures, the protection flag, and nothing personal', () => {
  const out = formatCheckoutPreview(checkoutPreviewFrom(fakeCheckoutPayload()), 'IDR');
  assert.ok(out.includes('🏪 **UGREEN Official Store**'));
  assert.ok(out.includes('  🚚 Shipping (Hemat Kargo, 2-3 hari): Rp3.500'));
  assert.ok(out.includes('  Total Harga (3 Barang): Rp399.000'));
  assert.ok(out.includes('  Diskon: -Rp2.500'));
  assert.ok(out.includes('**Total payable: Rp402.430**'));
  assert.ok(out.includes('pre-ticks damage protection ("Biaya Proteksi", Rp2.430)'));
  assert.ok(out.includes('the total above includes it'));
  assert.ok(out.includes('Nothing was ordered or paid.'));
  for (const s of PERSONAL) assert.ok(!out.includes(s), `preview text leaks "${s}"`);
});

test('formatCheckoutPreview: line totals when quantity exceeds one', () => {
  const out = formatCheckoutPreview(
    {
      shops: [
        {
          name: 'S',
          items: [{ name: 'Mouse', variant: null, quantity: 2, price: 5000000 }],
          shippingFee: 0,
          courier: null,
          deliveryDays: null,
        },
      ],
      breakdown: [],
      protection: null,
      coinsUsed: 0,
      voucher: null,
      totalPayable: 1000000000,
      canCheckout: true,
    },
    'IDR',
  );
  assert.ok(out.includes('2 × Rp50 = Rp100'));
});

test('checkoutPreviewFrom: empty payload yields an empty preview', () => {
  const p = checkoutPreviewFrom({});
  assert.deepEqual(p.shops, []);
  assert.deepEqual(p.breakdown, []);
  assert.equal(p.totalPayable, 0);
  assert.equal(p.canCheckout, false);
});

test('linesToPreviewPartial: matches what it can and reports the rest', () => {
  const hub = cartLine({ itemid: '1', shopid: '10', modelid: '100', name: 'Hub' });
  const { matched, skipped } = linesToPreviewPartial([hub], [
    { shopId: '10', itemId: '1' },
    { shopId: '99', itemId: '9', modelId: '90' },
  ]);
  assert.deepEqual(matched, [hub]);
  assert.equal(skipped.length, 1);
  assert.ok(skipped[0].ref.includes('99/9'));
  assert.ok(skipped[0].reason.includes('not in your cart'));
  assert.deepEqual(linesToPreviewPartial([hub], 'selected'), { matched: [], skipped: [] });
});
