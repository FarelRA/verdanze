import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CollectedResponse } from '../../src/browser/capture.js';
import { collectDeals, dealItem, flashStockText } from '../../src/tools/flashsale.js';

const card = (overrides: object = {}) => ({
  product_id_str: '104476334169',
  shop_id_str: '7494007749082449870',
  name: 'Mouse Wireless',
  discounted_price: 'Rp31.920',
  original_price_fmt: 'Rp100.000',
  discount: '-68%',
  stock: 37,
  applink: 'tokopedia://product/104476334169',
  url_desktop: 'https://www.tokopedia.com/unitech-indonesia/mouse-104476334169',
  rating: 4.8,
  ...overrides,
});

test('dealItem: maps a discovery card, scaling prices to whole units', () => {
  const item = dealItem(card());
  assert.ok(item);
  assert.equal(item.itemid, 104476334169);
  assert.equal(item.shopid, '7494007749082449870');
  assert.equal(item.price, 31920 * 100000);
  assert.equal(item.price_before_discount, 100000 * 100000);
  assert.equal(item.discount, '-68%');
  assert.equal(item.stock, 37);
  assert.equal(item.item_rating?.rating_star, 4.8);
  assert.equal(item.url, 'https://www.tokopedia.com/unitech-indonesia/mouse-104476334169');
});

test('dealItem: drops cards without an id or a name', () => {
  assert.equal(dealItem(card({ product_id_str: '', applink: '' })), null);
  assert.equal(dealItem(card({ name: '' })), null);
});

test('collectDeals: merges discovery responses and drops duplicates and other calls', () => {
  const batch = (ids: string[]): CollectedResponse => ({
    url: 'https://gql.tokopedia.com/graphql/DiscoveryComponentQuery',
    postData: '',
    json: [
      {
        data: {
          componentInfo: {
            data: { component: { data: ids.map((id) => card({ product_id_str: id })) } },
          },
        },
      },
    ],
  });
  const items = collectDeals([
    batch(['1', '2']),
    { url: 'https://gql.tokopedia.com/graphql/OtherQuery', postData: '', json: {} },
    batch(['2', '3']),
  ]);
  assert.deepEqual(
    items.map((i) => i.itemid),
    [1, 2, 3],
  );
});

test('flashStockText: claimed vs. allocated, and sold out', () => {
  const base = { itemid: 1, shopid: '1', name: 'x', price: 1 };
  assert.equal(flashStockText({ ...base, stock: 593, flash_sale_stock: 600 }), '📦 7/600 claimed');
  assert.equal(
    flashStockText({ ...base, stock: 0, flash_sale_stock: 600 }),
    '🔥 Sold out (📦 600/600 claimed)',
  );
  assert.equal(flashStockText(base), '');
});
