import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PdpItem, PdpModel, PdpResponse } from '../../src/api/types/product.js';
import { modelOptionLabels, pickModel } from '../../src/tools/cart/buy-box.js';
import { formatAdded, formatCart, summarizeCart } from '../../src/tools/cart/format.js';
import {
  acceptedUpdates,
  cartBlocksFromPayload,
  matchCartLine,
  removeCartLine,
  selectionUpdates,
  setCartLineChecked,
} from '../../src/tools/cart/rows.js';
import type { CartBlock, TokopediaCartPayload } from '../../src/tools/cart/types.js';
import { clearFakeCart, fakeCartRow, inFakeCart } from '../helpers/fake-dom.js';
import { cartLine, cartUpdate, placeholderItem, tickUpdate } from '../helpers/fixtures.js';

const block = (items: CartBlock['items']): CartBlock => ({ shops: [{ shopid: '1', shopname: 'Toko A' }], items });

test('formatCart: groups by shop and totals quantity × price', () => {
  const text = formatCart(
    [
      block([
        {
          itemid: '10',
          shopid: '1',
          modelid: '5',
          name: 'Kaos',
          model_name: 'Hitam',
          price: 5000000,
          quantity: 2,
        },
      ]),
      { shops: [{ shopid: '2', shopname: 'Empty' }], items: [] },
    ],
    'IDR',
  );
  assert.ok(text.startsWith('🛒 **Tokopedia Cart**: 2 items, Rp100 before vouchers & shipping'));
  assert.ok(text.includes('🏪 **Toko A**'));
  assert.ok(text.includes('• Kaos (Hitam)'));
  assert.ok(text.includes('2 × Rp50 = Rp100 | model_id: `5`'));
  assert.ok(!text.includes('Empty'));
});

test('formatCart: an empty cart says so', () => {
  assert.equal(formatCart([], 'IDR'), '🛒 Your Tokopedia cart is empty.');
});

test('summarizeCart: whole-unit totals, line totals and tick state', () => {
  const s = summarizeCart(
    [
      block([
        {
          itemid: '10',
          shopid: '1',
          modelid: '5',
          name: 'Kaos',
          model_name: 'Hitam',
          price: 5000000,
          price_before_discount: 7000000,
          quantity: 2,
          checkout: true,
        },
      ]),
    ],
    'IDR',
  );
  assert.equal(s.itemCount, 2);
  assert.equal(s.subtotal, 100);
  assert.deepEqual(s.shops[0].items[0], {
    itemId: '10',
    modelId: '5',
    name: 'Kaos',
    variant: 'Hitam',
    quantity: 2,
    unitPrice: 50,
    lineTotal: 100,
    priceBeforeDiscount: 70,
    ticked: true,
    url: 'https://www.tokopedia.com/product/1/10',
  });
});

test('summarizeCart: missing shop and variant fields fall back cleanly', () => {
  const s = summarizeCart(
    [
      {
        items: [
          {
            itemid: '10',
            shopid: '1',
            name: 'Kaos',
            price: 5000000,
            quantity: 1,
            currency: 'MYR',
          },
        ],
      },
      {
        shops: [{ shopid: '7' }],
        items: [
          {
            itemid: '11',
            shopid: '7',
            name: 'Topi',
            price: 3000000,
            price_before_discount: 3000000,
            quantity: 1,
          },
        ],
      },
      { shops: [{ shopid: '9', shopname: 'Empty' }] },
    ],
    'IDR',
  );
  assert.equal(s.currency, 'MYR');
  assert.equal(s.itemCount, 2);
  assert.equal(s.subtotal, 80);
  assert.equal(s.shops.length, 2);
  assert.equal(s.shops[0].shopId, null);
  assert.equal(s.shops[0].name, 'Shop ?');
  assert.equal(s.shops[0].items[0].modelId, null);
  assert.equal(s.shops[0].items[0].variant, null);
  assert.equal(s.shops[0].items[0].priceBeforeDiscount, null);
  assert.equal(s.shops[0].items[0].ticked, false);
  assert.equal(s.shops[1].name, 'Shop 7');
  assert.equal(s.shops[1].items[0].priceBeforeDiscount, null);
});

test('formatCart: bare lines, single quantity and unnamed shops', () => {
  const text = formatCart(
    [
      {
        items: [
          {
            itemid: '10',
            shopid: '1',
            name: 'Kaos',
            price: 5000000,
            price_before_discount: 5000000,
            quantity: 1,
          },
        ],
      },
      {
        shops: [{ shopid: '7' }],
        items: [{ itemid: '11', shopid: '7', name: 'Topi', price: 3000000, quantity: 1 }],
      },
    ],
    'IDR',
  );
  assert.ok(text.startsWith('🛒 **Tokopedia Cart**: 2 items, Rp80 before vouchers & shipping'));
  assert.ok(text.includes('🏪 **Shop ?**'));
  assert.ok(text.includes('🏪 **Shop 7**'));
  assert.ok(text.includes('• Kaos\n    1 × Rp50 | 🔗'));
  assert.ok(!text.includes('model_id:'));
  assert.ok(!text.includes('~~'));
});

test('formatCart: ticked lines, strikethrough price and line total', () => {
  const text = formatCart(
    [
      block([
        {
          itemid: '10',
          shopid: '1',
          modelid: '5',
          name: 'Kaos',
          price: 5000000,
          price_before_discount: 7000000,
          quantity: 2,
          checkout: true,
        },
      ]),
    ],
    'IDR',
  );
  assert.ok(text.includes('2 × Rp50 ~~Rp70~~ = Rp100'));
  assert.ok(text.includes('ticked for checkout'));
});

test('formatCart: one item reads singular', () => {
  const text = formatCart(
    [block([{ itemid: '10', shopid: '1', name: 'Kaos', price: 5000000, quantity: 1 }])],
    'IDR',
  );
  assert.ok(text.startsWith('🛒 **Tokopedia Cart**: 1 item, Rp50 before vouchers & shipping'));
});

test('cartBlocksFromPayload: string shop ids, parent item ids, tick state', () => {
  const payload: TokopediaCartPayload = {
    data: {
      cart_revamp_v4: {
        data: {
          available_section: {
            available_group: [
              {
                group_shop_v2_cart: [
                  {
                    shop: {
                      shop_id: '7494007749082449870',
                      shop_id_int: 7494007749082450000,
                      shop_name: 'Unitech Indonesia',
                    },
                    cart_details: [
                      {
                        products: [
                          {
                            parent_id: '103095693383',
                            product_id: '103095693385',
                            cart_id: 1797181390887136,
                            product_name: 'Mouse Wireless',
                            product_price: 37238,
                            product_price_data: { final_price: 37238, base_price: 100000 },
                            product_quantity: 2,
                            checkbox_state: true,
                          },
                          {
                            parent_id: '0',
                            product_id: '103724681987',
                            cart_id: 1797089055119441,
                            product_name: 'Stylus Pen',
                            product_price: 598500,
                            product_quantity: 1,
                            checkbox_state: false,
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
          unavailable_section: [],
        },
      },
    },
  };
  const blocks = cartBlocksFromPayload(payload);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].shops?.[0]?.shopid, '7494007749082449870');
  const [first, second] = blocks[0].items ?? [];
  // Variant lines name their parent listing; plain lines are their own item.
  assert.equal(first.itemid, '103095693383');
  assert.equal(first.modelid, '103095693385');
  assert.equal(first.shopid, '7494007749082449870');
  assert.equal(first.cartId, 1797181390887136);
  assert.equal(first.price, 37238 * 100000);
  assert.equal(first.price_before_discount, 100000 * 100000);
  assert.equal(first.quantity, 2);
  assert.equal(first.checkout, true);
  assert.equal(second.itemid, '103724681987');
  assert.equal(second.modelid, '103724681987');
  assert.equal(second.checkout, false);
});

test('cartBlocksFromPayload: missing payload sections yield no blocks', () => {
  assert.deepEqual(cartBlocksFromPayload({}), []);
  assert.deepEqual(cartBlocksFromPayload({ data: {} }), []);
});

test('modelOptionLabels: maps a model’s tier indexes to option labels', () => {
  const item = {
    item_id: 1,
    shop_id: 1,
    title: 't',
    tier_variations: [
      { name: 'Warna', options: ['Merah', 'Biru'] },
      { name: 'Ukuran', options: ['M', 'L'] },
    ],
  } as unknown as PdpItem;
  const model = {
    model_id: 9,
    name: 'Biru,L',
    price: 1,
    extinfo: { tier_index: [1, 1] },
  } as unknown as PdpModel;
  assert.deepEqual(modelOptionLabels(item, model), [
    { label: 'Biru', optional: false },
    { label: 'L', optional: false },
  ]);
});

test('modelOptionLabels: null when the indexes don’t line up with the tiers', () => {
  const item = {
    item_id: 1,
    shop_id: 1,
    title: 't',
    tier_variations: [{ name: 'Warna', options: ['Merah'] }],
  } as unknown as PdpItem;
  const model = { model_id: 9, name: 'x', price: 1, extinfo: { tier_index: [3] } } as unknown as PdpModel;
  assert.equal(modelOptionLabels(item, model), null);
});

test('modelOptionLabels: a listing without variants needs no clicks', () => {
  const item = { item_id: 1, shop_id: 1, title: 't' } as unknown as PdpItem;
  assert.deepEqual(modelOptionLabels(item, { model_id: 1, name: '', price: 1 } as PdpModel), []);
});

test('modelOptionLabels: a single-option tier is an optional click', () => {
  const item = {
    item_id: 1,
    shop_id: 1,
    title: 't',
    tier_variations: [
      { name: 'Model', options: ['EM16 Black'] },
      { name: 'Ukuran', options: ['M', 'L'] },
    ],
  } as unknown as PdpItem;
  const model = { model_id: 9, name: 'x', price: 1, extinfo: { tier_index: [0, 1] } } as unknown as PdpModel;
  assert.deepEqual(modelOptionLabels(item, model), [
    { label: 'EM16 Black', optional: true },
    { label: 'L', optional: false },
  ]);
});

test('modelOptionLabels: a placeholder tier with an empty option needs no clicks', () => {
  const model = { model_id: 9, name: '', price: 1, extinfo: { tier_index: [0] } } as unknown as PdpModel;
  assert.deepEqual(modelOptionLabels(placeholderItem, model), []);
});

test('pickModel: the only variant by default, the requested one by id', () => {
  const one = {
    item_id: 1,
    shop_id: 1,
    title: 't',
    models: [{ model_id: 7, name: 'A', price: 1 }],
  } as unknown as PdpItem;
  assert.equal(pickModel(one)?.model_id, 7);
  assert.equal(pickModel({ ...(one as object), models: [] } as unknown as PdpItem), undefined);
  const two = { ...(one as object), models: [{ model_id: 7, name: 'A', price: 1 }, { model_id: 8, name: 'B', price: 1 }] } as unknown as PdpItem;
  assert.equal(pickModel(two, '8')?.name, 'B');
});

test('pickModel: refuses an ambiguous, unknown or sold-out variant', () => {
  const item = {
    item_id: 1,
    shop_id: 1,
    title: 't',
    models: [
      { model_id: 7, name: 'A', price: 1 },
      { model_id: 8, name: 'B', price: 1, has_stock: false },
    ],
  } as unknown as PdpItem;
  assert.throws(() => pickModel(item), /has 2 variants/);
  assert.throws(() => pickModel(item, '9'), /not a variant/);
  assert.throws(() => pickModel(item, '8'), /out of stock/);
});

test('formatAdded: reports the add even when Tokopedia left the price block out', () => {
  // This runs after the item is in the cart; a throw here would invite a
  // retry that adds it a second time.
  const item = { title: 'Kabel USB-C', currency: 'IDR' } as unknown as PdpItem;
  const bare = formatAdded({ item } as unknown as PdpResponse['data'], undefined, 2, 'https://x/p', null);
  assert.ok(bare.startsWith('✅ Added to your Tokopedia cart.\n📦 Kabel USB-C\n🔢 Quantity: 2\n'));

  const model = { model_id: 8, name: '2m', price: 2500000000 } as unknown as PdpModel;
  const sent = formatAdded(
    { item } as unknown as PdpResponse['data'],
    model,
    1,
    'https://x/p',
    '{"modelid":9}',
  );
  assert.ok(sent.includes('📦 Kabel USB-C (2m)\n🔢 Quantity: 1 × Rp25.000'));
  assert.ok(sent.endsWith('⚠️ Tokopedia recorded model_id 9, not 8. Check your cart.'));
});

test('formatAdded: no item block at all still reports the add', () => {
  const text = formatAdded(undefined, undefined, 1, 'https://x/p', '{"modelid":3}');
  assert.ok(text.includes('📦 Item\n🔢 Quantity: 1\n'));
  assert.ok(!text.includes('recorded model_id'));
});

test('matchCartLine: by item, by item and variant, and never a guess between variants', () => {
  const lines = [
    cartLine({ itemid: '1', shopid: '9', modelid: '10', name: 'A' }),
    cartLine({ itemid: '1', shopid: '9', modelid: '11', name: 'A', quantity: 2 }),
    cartLine({ itemid: '2', shopid: '9', modelid: '20', name: 'B' }),
  ];
  assert.equal(matchCartLine(lines, { itemId: '2' }).modelid, '20');
  assert.equal(matchCartLine(lines, { itemId: '1', modelId: '11' }).quantity, 2);
  assert.throws(() => matchCartLine(lines, { itemId: '1' }), /in your cart in 2 variants/);
  assert.throws(() => matchCartLine(lines, { itemId: '3' }), /Item 3 is not in your cart/);
  assert.throws(
    () => matchCartLine(lines, { shopId: '8', itemId: '2' }),
    /Item 8\/2 is not in your cart/,
  );
});

test('acceptedUpdates: counts only accepted updates naming this line at this quantity', () => {
  const got = [
    cartUpdate(555, 2),
    cartUpdate(555, 3), // a different quantity
    cartUpdate(556, 2), // a different line
    cartUpdate(555, 2, false), // Tokopedia refused it
    { url: 'https://gql.tokopedia.com/graphql/update_cart_v2', postData: 'not json', json: {} },
  ];
  assert.equal(acceptedUpdates(got, 555, 2), 1);
  assert.equal(acceptedUpdates(got, 555, 3), 1);
  assert.equal(acceptedUpdates(got, undefined, 2), 0);
});

test('selectionUpdates: counts accepted tick calls naming this line', () => {
  const got = [tickUpdate(555, true), tickUpdate(555, false), tickUpdate(556, true)];
  assert.equal(selectionUpdates(got, 555, true), 1);
  assert.equal(selectionUpdates(got, 555, false), 1);
  assert.equal(selectionUpdates(got, undefined, true), 0);
});

test('cart rows: setCartLineChecked clicks only when the state differs', async () => {
  const a = fakeCartRow('Kaos Polos', { ticked: false });
  const b = fakeCartRow('Topi', { ticked: true });
  const page = inFakeCart([a.row, b.row]);
  try {
    assert.deepEqual(await setCartLineChecked(page, 'Kaos Polos', true), { found: true, clicked: true });
    assert.equal(a.box.clicks, 1);
    assert.deepEqual(await setCartLineChecked(page, 'Topi', true), { found: true, clicked: false });
    assert.equal(b.box.clicks, 0);
    assert.deepEqual(await setCartLineChecked(page, 'Tidak Ada', true), { found: false, clicked: false });
  } finally {
    clearFakeCart();
  }
});

test('cart rows: removeCartLine clicks the trash button of the matching row only', async () => {
  const a = fakeCartRow('Kaos Polos');
  const b = fakeCartRow('Topi');
  const page = inFakeCart([a.row, b.row]);
  try {
    assert.equal(await removeCartLine(page, 'Topi'), true);
    assert.deepEqual([a.trash.clicks, b.trash.clicks], [0, 1]);
    assert.equal(await removeCartLine(page, 'Tidak Ada'), false);
  } finally {
    clearFakeCart();
  }
});
