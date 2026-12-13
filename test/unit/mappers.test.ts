import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CollectedResponse } from '../../src/browser/capture.js';
import {
  collectOrders,
  deepFindItems,
  formatOrder,
  idrOf,
  normalizeItem,
  normalizeOrder,
  orderSummary,
} from '../../src/tools/account/orders.js';
import {
  categorySummary,
  formatCategories,
  recommendResult,
} from '../../src/tools/discover/categories.js';
import { dealItem, dealSessions } from '../../src/tools/flashsale.js';
import { formatComparison } from '../../src/tools/product/compare.js';
import { summarizeProduct } from '../../src/tools/product/summary.js';
import type { ProductSummary } from '../../src/tools/product/summary.js';
import { mousePdp } from '../helpers/fixtures.js';
import { assembleShopBase, shopInfoFromCache, shopProductsFrom } from '../../src/tools/shop.js';
import { checkoutPreviewFrom } from '../../src/tools/checkout/preview.js';
import { modelOptionLabels } from '../../src/tools/cart/buy-box.js';
import type { PdpItem, PdpModel } from '../../src/api/types/product.js';

test('orders: idrOf and normalizeItem field fallbacks', () => {
  assert.equal(idrOf(5000), 5000);
  assert.equal(idrOf('Rp50.000'), 50000);
  assert.equal(idrOf(''), undefined);
  assert.equal(idrOf(null), undefined);
  assert.equal(idrOf({}), undefined);

  const a = normalizeItem({ product_name: 'A', productPrice: 'Rp10.000', quantity: 0 });
  assert.deepEqual(
    [a.name, a.amount, a.priceRaw, a.model_name],
    ['A', 1, 10000 * 100000, null],
  );
  const b = normalizeItem({ name: 'B', priceInt: 2000, qty: 3, variant: 'Merah', unknown: 1 });
  assert.deepEqual([b.name, b.amount, b.model_name], ['B', 3, 'Merah']);
  const c = normalizeItem({ item: 1 });
  assert.deepEqual([c.name, c.amount, c.priceRaw], ['', 1, 0]);
});

test('orders: deepFindItems finds nested item arrays, ignores the rest', () => {
  assert.equal(deepFindItems({ a: 1 }), null);
  assert.equal(deepFindItems(null), null);
  assert.equal(deepFindItems('text'), null);
  const found = deepFindItems({ wrap: [{ list: [{ product_name: 'X', price: 1 }] }] });
  assert.equal(found?.[0].product_name, 'X');
  const byName = deepFindItems([[{ name: 'Y', priceInt: 2 }]]);
  assert.equal(byName?.[0].name, 'Y');
});

test('orders: normalizeOrder without shops array, collectOrders skips id-less orders', () => {
  const o = normalizeOrder({
    orderID: 'o1',
    status: 'label_waiting',
    total: 'Rp25.000',
    items: [{ productName: 'Solo', price: 25000 }],
  });
  assert.equal(o.orderId, 'o1');
  assert.equal(o.shops[0]?.name, 'Shop');
  assert.equal(o.totalRaw, 25000 * 100000);
  assert.ok(formatOrder(o, 1).includes('Solo'));
  assert.equal(orderSummary(o).total, 25000);

  const bare = normalizeOrder({ orderUUID: 'o2' });
  assert.equal(bare.status, 'Unknown');
  assert.equal(bare.totalRaw, undefined);
  assert.ok(!formatOrder(bare, 2).includes('💰'));

  const collected: CollectedResponse[] = [
    {
      url: 'https://gql.tokopedia.com/graphql/GetOrderHistory',
      postData: '',
      json: [{ data: { uohOrders: { orders: [{ status: 'x' }, { verticalID: 'z1' }] } } }],
    },
  ];
  assert.deepEqual(collectOrders(collected).map((x) => x.orderId), ['z1']);
  assert.deepEqual(collectOrders([]), []);
});

test('categories: recommendResult price and shop fallbacks', () => {
  const fromFmt = recommendResult({
    name: 'Fmt',
    productPriceFmt: 'Rp75.000',
    productSlashedPrice: 'Rp100.000',
    productDiscountPercentage: 25,
    rating: 4.5,
    countReview: 12,
    shop: { shopID: '9', location: 'Bandung', is_official: true },
  });
  assert.equal(fromFmt?.price, 75000 * 100000);
  assert.equal(fromFmt?.priceBeforeDiscount, 100000 * 100000);
  assert.equal(fromFmt?.discountPercent, 25);
  assert.equal(fromFmt?.sold, 12);
  assert.equal(fromFmt?.shopid, '9');
  assert.equal(fromFmt?.shopLocation, 'Bandung');
  assert.equal(fromFmt?.isOfficialShop, true);

  const bare = recommendResult({ name: 'Bare', priceInt: 1000 });
  assert.equal(bare?.priceBeforeDiscount, undefined);
  assert.equal(bare?.ratingStar, undefined);
  assert.equal(bare?.shopid, '');
  assert.equal(recommendResult({ name: 'X', priceInt: 0 }), null);
  assert.equal(recommendResult('text'), null);
  assert.equal(recommendResult(undefined), null);
});

test('categories: summary and formatting with and without children', () => {
  const node = {
    catid: 5,
    display_name: 'Aksesoris',
    path: 'aksesoris',
    children: [{ catid: 6, display_name: 'Case', path: 'aksesoris/case' }],
  };
  assert.deepEqual(categorySummary(node), { id: '5', name: 'Aksesoris', subcategoryCount: 1 });
  assert.deepEqual(categorySummary({ ...node, children: null }), {
    id: '5',
    name: 'Aksesoris',
    subcategoryCount: 0,
  });
  const top = formatCategories([node]);
  assert.ok(top.includes('Tokopedia categories'));
  assert.ok(top.includes('1 subcategories'));
  const sub = formatCategories(node.children as never[], node);
  assert.ok(sub.includes('2. Case') === false, 'single child lists as 1.');
  assert.ok(sub.includes('1. Case | 🆔 `6`'));
});

test('flashsale: dealItem numeric and object price shapes, shop fallbacks', () => {
  const numeric = dealItem({
    product_id_str: '999',
    name: 'Numeric',
    priceInt: 50000,
    originalPriceInt: 90000,
    shop: { id: '77' },
    stock: 3,
    flashSaleStock: 10,
  });
  assert.equal(numeric?.price, 50000 * 100000);
  assert.equal(numeric?.price_before_discount, 90000 * 100000);

  const objectPriced = dealItem({
    name: 'Obj',
    price: { value: 12000 },
    slashedPrice: 'Rp20.000',
    shop_id_str: '55',
    applink: 'tokopedia://product/4242',
  });
  assert.equal(objectPriced?.itemid, 4242, 'id falls back to the applink');
  assert.equal(objectPriced?.price, 12000 * 100000);
  assert.equal(objectPriced?.shopid, '55');

  const anchorOnly = dealItem({ name: 'Anchor', anchor_product_id_str: '88' });
  assert.equal(anchorOnly?.itemid, 88);

  assert.equal(dealItem({ name: 'NoId' }), null);
  assert.equal(dealItem({ product_id_str: '1' }), null);
});

test('flashsale: dealSessions reads embedded session info', () => {
  const payload = [
    {
      data: {
        componentInfo: {
          data: {
            component: {
              additional_info: {
                sessions: [
                  { name: 'Sesi 1', startTime: 100, endTime: 200, isOngoing: true },
                  { start_time: 300, end_time: 400 },
                ],
              },
            },
          },
        },
      },
    },
  ];
  const sessions = dealSessions(payload);
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].name, 'Sesi 1');
  assert.equal(sessions[0].start_time, 100);
  assert.equal(sessions[1].is_ongoing, false);
  assert.deepEqual(dealSessions({}), []);
  assert.deepEqual(dealSessions(null), []);
});

test('shop: shopInfoFromCache resolves refs and misses cleanly', () => {
  const cache = {
    'x.shopInfoByID({"id":1}).result.0': {
      shopCore: { type: 'id', id: 'core1' },
      favoriteData: { totalFavorite: 10, alreadyFavorited: 1 },
    },
    core1: { shopID: '222', name: 'Logi', domain: 'logi' },
  };
  const result = shopInfoFromCache(cache);
  assert.equal((result?.shopCore as { name: string }).name, 'Logi');
  assert.equal(shopInfoFromCache({}), null);
  assert.equal(shopInfoFromCache({ 'a.shopInfoByID.result.0': null }), null);
});

test('shop: assembleShopBase badges, vacation and bad dates', () => {
  const base = assembleShopBase(
    {
      shopCore: { shopID: '222', name: 'Logi', domain: 'logi' },
      shopStats: { rating: 4.9 },
      favoriteData: { totalFavorite: 100 },
      goldOS: { isOfficial: true, isGold: true, badge: 'x' },
      createInfo: { openSince: 'not-a-date' },
      closedInfo: { closedNote: 'closed for holiday' },
      activeProduct: 12,
    },
    '  About us  ',
  );
  assert.equal(base.shopid, '222');
  assert.equal(base.is_official_shop, true);
  assert.equal(base.is_preferred_plus_seller, true);
  assert.equal(base.is_verified, true);
  assert.equal(base.vacation, true);
  assert.equal(base.ctime, undefined);
  assert.equal(base.description, 'About us');

  const bare = assembleShopBase({});
  assert.equal(bare.name, '');
  assert.equal(bare.vacation, undefined);
  assert.equal(bare.description, null);
});

test('shop: shopProductsFrom skips priceless rows and de-duplicates', () => {
  const collected: CollectedResponse[] = [
    {
      url: 'https://gql.tokopedia.com/graphql/ShopProducts',
      postData: '',
      json: [
        {
          data: {
            GetShopProduct: {
              data: [
                {
                  parent_id: '111',
                  name: 'Mouse',
                  price: { text_idr: 'Rp10.000' },
                  stats: { averageRating: 4.5, reviewCount: 9 },
                  product_url: 'https://www.tokopedia.com/logi/mouse',
                },
                { parent_id: '111', name: 'Mouse dupe', price: { text_idr: 'Rp10.000' } },
                { parent_id: '112', name: 'NoPrice' },
                { name: '', price: { text_idr: 'Rp1.000' } },
              ],
            },
          },
        },
      ],
    },
  ];
  const rows = shopProductsFrom(collected);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].itemid, 111);
  assert.equal(rows[0].price, 10000 * 100000);
  assert.equal(rows[0].ratingStar, 4.5);
  assert.equal(rows[0].sold, 9);
});

test('compare: rows degrade to n/a per missing field', () => {
  const bare = {
    shopId: '1',
    itemId: '2',
    url: 'https://x',
    title: 'Bare',
    currency: 'IDR',
    price: 0,
    priceMax: null,
    priceBeforeDiscount: null,
    discountPercent: null,
    priceWithVoucher: null,
    voucherCode: null,
    rating: null,
    ratingCount: null,
    sold: null,
    stock: null,
    brand: null,
    condition: 'unknown',
    categories: [],
    variantCount: 0,
    shopName: null,
    shopRating: null,
    location: null,
    officialShop: false,
    shipsFrom: null,
    shippingFee: null,
    freeShipping: false,
  } as unknown as ProductSummary;
  const out = formatComparison([bare, summarizeProduct(mousePdp)]);
  assert.ok(out.includes('n/a'));
  assert.ok(out.includes('Unknown'));
});

test('preview mapper: logistic miss, first-option fallback, protection labels', () => {
  const payload = {
    data: {
      marketplace_checkout_page: {
        status: 'OK',
        data: {
          errors: [],
          group_address: [
            {
              group_shop: [
                {
                  cart_string: 'no-logistic-match',
                  group_information: { name: 'Shop X' },
                  group_shop_v2_saf: [
                    {
                      cart_details: [
                        {
                          products: [
                            {
                              product_name: 'Item',
                              product_price: 1000,
                              product_quantity: 1,
                              variant_description_detail: { variant_name: ['Merah'] },
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
            {
              group_shop: [
                {
                  cart_string: 'key-2',
                  group_information: { name: 'Shop Y' },
                  shipment_information: { estimation: '3-4 hari' },
                  group_shop_v2_saf: [
                    { cart_details: [{ products: [{ product_name: 'Item2', product_price: 2000 }] }] },
                  ],
                },
              ],
            },
          ],
          logistic: [
            {
              unique_id: 'key-2',
              shipping_options: [
                { name: 'Reguler', normal_price: 8000, sale_price: 8000, is_selected: false },
              ],
            },
          ],
          price_summary: {
            grand_total: { price: 11000 },
            price_component: [
              { text: 'Total Harga (2 Barang)', final_price: 3000 },
              { text: 'Total Asuransi Pengiriman', final_price: 500 },
            ],
          },
          promo: { total_discount_amount: 0 },
          bonus: {},
        },
      },
    },
  };
  const p = checkoutPreviewFrom(payload);
  assert.equal(p.shops.length, 2);
  assert.equal(p.shops[0].courier, null, 'no logistic entry for this shop');
  assert.equal(p.shops[0].shippingFee, 0);
  assert.equal(p.shops[0].items[0].variant, 'Merah');
  assert.equal(p.shops[1].courier, 'Reguler', 'first option when none is selected');
  assert.equal(p.shops[1].deliveryDays, '3-4 hari');
  assert.equal(p.protection?.amount, 500 * 100000);
  assert.equal(p.totalPayable, 11000 * 100000);
});

test('buy-box labels: out-of-range and mismatched tier indexes fail closed', () => {
  const item = {
    item_id: 1,
    shop_id: 1,
    title: 't',
    tier_variations: [{ name: 'Warna', options: ['Merah', 'Biru'] }],
  } as unknown as PdpItem;
  const outOfRange = { model_id: 9, name: 'x', price: 1, extinfo: { tier_index: [7] } } as unknown as PdpModel;
  assert.equal(modelOptionLabels(item, outOfRange), null);
  const wrongCount = { model_id: 9, name: 'x', price: 1, extinfo: { tier_index: [] } } as unknown as PdpModel;
  assert.equal(modelOptionLabels(item, wrongCount), null);
  const noExtinfo = { model_id: 9, name: 'x', price: 1 } as unknown as PdpModel;
  assert.equal(modelOptionLabels(item, noExtinfo), null);
});
