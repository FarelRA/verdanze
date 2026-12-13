import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import type { PdpResponse } from '../../src/api/types/product.js';
import { formatComparison } from '../../src/tools/product/compare.js';
import { priceText, voucherPrice } from '../../src/tools/product/pricing.js';
import { sellerLines, shippingLines, specLines } from '../../src/tools/product/sections.js';
import { formatProduct, productShape, summarizeProduct } from '../../src/tools/product/summary.js';
import { resultData, searchShape } from '../../src/tools/search/format.js';
import { mousePdp } from '../helpers/fixtures.js';

test('priceText: formats a single MYR price with the shared currency table', () => {
  // Regression: the product tool used to format every non-IDR price with
  // Indonesian rules, rendering RM163.03 as "MYR 163,03".
  assert.equal(
    priceText({ single_value: 16303000, range_min: -1, range_max: -1 }, 'MYR'),
    'RM163.03',
  );
});

test('priceText: formats an IDR price unchanged', () => {
  assert.equal(
    priceText({ single_value: 15000000000, range_min: -1, range_max: -1 }, 'IDR'),
    'Rp150.000',
  );
});

test('priceText: renders a range when min and max differ', () => {
  assert.equal(
    priceText({ single_value: 0, range_min: 1000000, range_max: 2500000 }, 'MYR'),
    'RM10.00 to RM25.00',
  );
});

test('priceText: treats a -1 range as a single price', () => {
  assert.equal(
    priceText({ single_value: 5000000, range_min: -1, range_max: -1 }, 'SGD'),
    'S$50.00',
  );
});

test('specLines: keeps real specs, drops synthetic rows and "-" blanks', () => {
  const lines = specLines([
    { name: 'Discount stock', value: 'IN STOCK', id: null },
    { name: 'Brand', value: '-', id: 1 },
    { name: 'Material', value: 'Synthetic', id: 100134 },
  ]);
  assert.deepEqual(lines, ['  • Material: Synthetic']);
});

test('shippingLines: origin, fee range, free-shipping threshold and delivery estimate', () => {
  const lines = shippingLines(
    {
      free_shipping: {
        has_fss: true,
        min_spend: { single_value: 15000000000, range_min: -1, range_max: -1 },
      },
      shipping_fee_info: {
        ship_from_location: 'KAB. BANDUNG',
        price: { single_value: -1, range_min: 0, range_max: 1500000000 },
      },
      ungrouped_channel_infos: [
        { name: 'Reguler', channel_delivery_info: { edt_text: 'Guaranteed to get by 1 Oct' } },
      ],
    },
    'IDR',
  );
  assert.deepEqual(lines, [
    '  📍 Ships from: KAB. BANDUNG',
    '  💸 Shipping fee: Rp0 to Rp15.000',
    '  🚚 Free shipping on orders over Rp150.000',
    '  🕒 Reguler: Guaranteed to get by 1 Oct',
  ]);
});

test('shippingLines: nothing to say without a shipping block', () => {
  assert.deepEqual(shippingLines(undefined, 'IDR'), []);
});

test('sellerLines: badges, stats and a vacation warning', () => {
  const lines = sellerLines({
    shopid: '9',
    name: 'Doclo.id',
    rating_star: 4.71,
    response_rate: 79,
    follower_count: 2634,
    is_verified: true,
    vacation: true,
  });
  assert.equal(lines[0], '  🏪 Doclo.id [Verified] · Shop ID `9`');
  assert.equal(lines[1], '  ⭐ 4.7 | 💬 79% response | 👥 2.634 followers');
  assert.ok(lines[2].includes('vacation'));
});

// reviews

test('voucherPrice: splits the headline price into without and with the shop voucher', () => {
  const price = { single_value: 29577200000, range_min: -1, range_max: -1 };
  const shop_voucher = { voucher_code: 'SVC-1', voucher_discount: 914800000 };
  assert.deepEqual(
    voucherPrice({ price, final_price_info: { final_price_vouchers: { shop_voucher } } }),
    { price: 30492000000, withVoucher: 29577200000, code: 'SVC-1' },
  );
  assert.equal(voucherPrice({ price }), undefined);
  assert.equal(voucherPrice({ price, final_price_info: null }), undefined);
});

test('summarizeProduct: prices in whole units, with the voucher kept apart', () => {
  const p = summarizeProduct(mousePdp);
  assert.deepEqual(z.object(productShape).parse(p), p, 'matches the advertised output schema');
  assert.equal(p.price, 304920);
  assert.equal(p.priceWithVoucher, 295772);
  assert.equal(p.priceBeforeDiscount, 488000);
  assert.equal(p.discountPercent, 38);
  assert.equal(p.priceMax, null);
  assert.deepEqual(
    [
      p.rating,
      p.ratingCount,
      p.sold,
      p.stock,
      p.condition,
      p.shopName,
      p.officialShop,
      p.shippingFee,
    ],
    [4.87, 1234, '1,2rb', 120, 'new', 'ProtoArc Official', true, 9000],
  );
  assert.equal(p.url.endsWith('/product/78730497/47060432055'), true);
});

test('structured output survives Tokopedia sending a field as another type', () => {
  // Tokopedia's payloads carry no contract: a count shown as text today can be a
  // number tomorrow. The output schema is enforced, so each field is read as
  // the type the schema promises.
  const odd = structuredClone(mousePdp) as unknown as Record<string, Record<string, unknown>>;
  odd.product_review.sold_count_display = 1200;
  odd.product_review.total_rating_count = '1234';
  odd.item.brand = 77;
  odd.item.item_rating = { rating_star: '4.87' };
  odd.item.stock = '120';
  odd.item.currency = null;
  odd.item.categories = [{ display_name: 5 }, { display_name: null }];
  const p = summarizeProduct(odd as unknown as typeof mousePdp);
  assert.deepEqual(z.object(productShape).parse(p), p);
  assert.deepEqual(
    [p.sold, p.ratingCount, p.brand, p.rating, p.stock, p.categories],
    ['1200', 1234, '77', 4.87, 120, ['5']],
  );

  const card = resultData({
    itemid: 3,
    shopid: 4,
    name: 'Mouse',
    price: '30492000000',
    ratingStar: '4.5',
    soldText: 10000,
    shopLocation: 0,
  } as unknown as Parameters<typeof resultData>[0]);
  assert.deepEqual(z.object(searchShape).shape.results.element.parse(card), card);
  assert.deepEqual(
    [card.price, card.rating, card.sold, card.location],
    [304920, 4.5, '10000', '0'],
  );
});

test('summarizeProduct: a variant price range, and blanks as null', () => {
  const p = summarizeProduct({
    item: { item_id: 1, shop_id: 2, title: 'T' },
    product_price: { price: { single_value: -1, range_min: 1000000000, range_max: 2500000000 } },
  } as unknown as NonNullable<PdpResponse['data']>);
  assert.deepEqual([p.price, p.priceMax], [10000, 25000]);
  assert.deepEqual(
    [p.priceBeforeDiscount, p.discountPercent, p.priceWithVoucher, p.rating, p.stock, p.shopName],
    [null, null, null, null, null, null],
  );
  assert.equal(p.condition, 'unknown');
});

test('formatProduct: renders the summary', () => {
  const text = formatProduct(mousePdp, summarizeProduct(mousePdp));
  assert.match(text, /💰 \*\*Price:\*\* Rp304\.920 ~~Rp488\.000~~ \(-38%\)/);
  assert.match(text, /🎟 \*\*With shop voucher:\*\* Rp295\.772 \(code `SVC-1`\)/);
  assert.match(text, /⭐ Rating: 4\.87 \(1\.234 reviews\)/);
  assert.match(text, /🗂 Category: Komputer › Mouse/);
  assert.match(text, /💸 Shipping fee: Rp9\.000 to Rp19\.000/);
});

test('formatComparison: one column per product, cheapest by reachable price', () => {
  const voucher = summarizeProduct(mousePdp);
  const plain = {
    ...voucher,
    itemId: '2',
    title: 'Plain | Mouse',
    price: 299000,
    priceWithVoucher: null,
    priceBeforeDiscount: null,
    discountPercent: null,
    rating: null,
    stock: null,
    freeShipping: true,
  };
  const lines = formatComparison([voucher, plain]).split('\n');
  const row = (label: string) => lines.find((l) => l.startsWith(`| ${label} |`));

  assert.equal(lines[2], '| | #1 | #2 |');
  assert.equal(row('Product'), '| Product | Mouse Wireless | Plain / Mouse |');
  assert.equal(row('Price'), '| Price | Rp304.920 | Rp299.000 |');
  assert.equal(row('With shop voucher'), '| With shop voucher | Rp295.772 | n/a |');
  assert.equal(row('Discount'), '| Discount | -38% (was Rp488.000) | n/a |');
  assert.equal(row('Rating'), '| Rating | ⭐ 4.87 (1.234) | n/a |');
  assert.equal(row('Stock'), '| Stock | 120 | n/a |');
  assert.equal(
    row('Shipping'),
    '| Shipping | from Rp9.000, ships from Jakarta | free shipping, ships from Jakarta |',
  );
  assert.equal(
    lines.at(-1),
    '💰 Lowest price: #1 at Rp295.772 with its shop voucher. Shipping is not included.',
  );
});

test('priceText and voucherPrice: ranges and absent-voucher cases', () => {
  assert.equal(
    priceText({ single_value: 10000000000, range_min: 9000000000, range_max: 11000000000 }, 'IDR'),
    'Rp90.000 to Rp110.000',
  );
  assert.equal(priceText({ single_value: 10000000000, range_min: -1, range_max: -1 }, 'IDR'), 'Rp100.000');
  assert.equal(voucherPrice({ price: { single_value: 10000000000, range_min: -1, range_max: -1 } }), undefined);
  assert.equal(
    voucherPrice({
      price: { single_value: 10000000000, range_min: -1, range_max: -1 },
      final_price_info: { final_price_vouchers: { shop_voucher: { voucher_discount: 0 } } },
    }),
    undefined,
  );
});

test('specLines: every real spec row is listed, uncapped', () => {
  const attrs = Array.from({ length: 13 }, (_, i) => ({ name: `S${i}`, value: 'v', id: i + 1 }));
  const lines = specLines(attrs);
  assert.equal(lines.length, 13);
  assert.ok(lines.at(-1)?.includes('S12: v'));
});

test('sellerLines: product count joins the stats', () => {
  const lines = sellerLines({ shopid: '9', name: 'S', item_count: 50, rating_star: 4.9 });
  assert.ok(lines[1].includes('50 products'));
});

test('summarizeProduct: sold falls back to historical count, location recorded', () => {
  const p = summarizeProduct({
    item: { item_id: 1, shop_id: 2, title: 'T', historical_sold: 4321, shop_location: 'Jakarta' },
    product_price: { price: { single_value: 100000000, range_min: -1, range_max: -1 } },
  } as unknown as NonNullable<PdpResponse['data']>);
  assert.equal(p.sold, '4.321');
  assert.equal(p.location, 'Jakarta');
});

test('formatProduct: long descriptions render in full, structured too', () => {
  const data = structuredClone(mousePdp);
  data.item.description = 'word '.repeat(120);
  const summary = summarizeProduct(data);
  const text = formatProduct(data, summary);
  assert.ok(text.includes('word word word word word word word word word word'));
  assert.ok(!text.includes('truncated here'));
  assert.equal(summary.description?.length, 599);
});

test('summarizeProduct: a bare listing falls back on every optional field', () => {
  const data = {
    item: { item_id: 1, shop_id: 2, title: 'Bare' },
    product_price: { price: { single_value: 100000000, range_min: -1, range_max: -1 } },
  } as unknown as NonNullable<PdpResponse['data']>;
  const p = summarizeProduct(data);
  assert.equal(p.title, 'Bare');
  assert.equal(p.price, 1000);
  assert.equal(p.priceMax, null);
  assert.equal(p.priceBeforeDiscount, null);
  assert.equal(p.discountPercent, null);
  assert.equal(p.rating, null);
  assert.equal(p.ratingCount, null);
  assert.equal(p.sold, null);
  assert.equal(p.stock, null);
  assert.equal(p.brand, null);
  assert.equal(p.condition, 'unknown');
  assert.deepEqual(p.categories, []);
  assert.equal(p.variantCount, 0);
  assert.equal(p.shopName, null);
  assert.equal(p.shopRating, null);
  assert.equal(p.shippingFee, null);
  assert.equal(p.freeShipping, false);

  const text = formatProduct(data, p);
  assert.ok(text.includes('Rating: N/A'));
  assert.ok(!text.includes('Sold:'));
  assert.ok(text.includes('Condition: Unknown'));
  assert.ok(text.includes('Location: N/A'));
});

test('summarizeProduct: ranged price, used condition, cmt count and stock fallback', () => {
  const data = {
    item: {
      item_id: 1,
      shop_id: 2,
      title: 'Ranged',
      condition: 2,
      normal_stock: 7,
      categories: [{ display_name: 'Audio' }, {}],
      models: [
        { model_id: 1, name: 'A', price: 1 },
        { model_id: 2, name: 'B', price: 1 },
      ],
      tier_variations: [{ name: 'Warna', options: ['A', 'B'] }],
    },
    product_price: {
      price: { single_value: 0, range_min: 100000000, range_max: 200000000 },
      price_before_discount: { single_value: 500000000, range_min: -1, range_max: -1 },
    },
    product_review: { cmt_count: 42, historical_sold_display: '1,5rb' },
    product_shipping: {
      shipping_fee_info: {
        ship_from_location: 'Jakarta',
        price: { single_value: -1, range_min: 900000000, range_max: 1900000000 },
      },
    },
  } as unknown as NonNullable<PdpResponse['data']>;
  const p = summarizeProduct(data);
  assert.equal(p.price, 1000);
  assert.equal(p.priceMax, 2000);
  assert.equal(p.priceBeforeDiscount, 5000);
  assert.equal(p.discountPercent, 80);
  assert.equal(p.ratingCount, 42);
  assert.equal(p.sold, '1,5rb');
  assert.equal(p.stock, 7);
  assert.equal(p.condition, 'used');
  assert.deepEqual(p.categories, ['Audio']);
  assert.equal(p.variantCount, 2);
  assert.equal(p.shippingFee, 9000);
  assert.equal(p.shipsFrom, 'Jakarta');

  const text = formatProduct(data, p);
  assert.ok(text.includes('Rp1.000 to Rp2.000'));
  assert.ok(text.includes('Condition: Used'));
  assert.ok(text.includes('2 variants. Use get_product_variants'));
});

test('formatComparison: brand, condition and variant rows', () => {
  const voucher = summarizeProduct(mousePdp);
  const lines = formatComparison([
    voucher,
    { ...voucher, itemId: '2', title: 'Other', variantCount: 3 },
  ]).split('\n');
  const row = (label: string) => lines.find((l) => l.startsWith(`| ${label} |`));
  assert.ok(row('Brand'));
  assert.ok(row('Condition')?.includes('New'));
  assert.ok(row('Variants'));
});

