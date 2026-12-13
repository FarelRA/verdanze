import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import type { TokopediaSearchProduct } from '../../src/api/types/search.js';
import { searchResultsFromTokopedia } from '../../src/tools/search/cards.js';
import {
  buildSearchPath,
  formatResultList,
  resultData,
  searchShape,
} from '../../src/tools/search/format.js';

/** One product in the live SearchProductV5 shape. */
function fakeProduct(overrides: Partial<TokopediaSearchProduct> = {}): TokopediaSearchProduct {
  return {
    id: '103095693385',
    name: 'Mouse Wireless Silent Click 2.4GHz Unitech PS-105',
    url: 'https://www.tokopedia.com/unitech-indonesia/mouse-wireless-1734600443890141134-1734600798162159566?src=search',
    meta: { parentID: '103095693383' },
    shop: { id: '7494007749082449870', name: 'Unitech Indonesia', city: 'Jakarta Utara', tier: 1 },
    price: { number: 31920, original: 'Rp100.000', discountPercentage: 68 },
    rating: '4.8',
    ...overrides,
  };
}

test('searchResultsFromTokopedia: normalises a live-shaped card', () => {
  const [r] = searchResultsFromTokopedia([fakeProduct()]);
  assert.equal(r.name, 'Mouse Wireless Silent Click 2.4GHz Unitech PS-105');
  assert.equal(r.itemid, 103095693383, 'the parent listing id, not the SKU id');
  assert.equal(r.shopid, '7494007749082449870');
  assert.equal(r.price, 31920 * 100000);
  assert.equal(r.priceBeforeDiscount, 100000 * 100000);
  assert.equal(r.discountPercent, 68);
  assert.equal(r.ratingStar, 4.8);
  assert.equal(r.shopLocation, 'Jakarta Utara');
  assert.equal(r.isOfficialShop, false);
  assert.equal(r.currency, 'IDR');
  assert.equal(
    r.url,
    'https://www.tokopedia.com/unitech-indonesia/mouse-wireless-1734600443890141134-1734600798162159566',
  );
});

test('searchResultsFromTokopedia: official tier, price ranges, and drops', () => {
  const official = fakeProduct({
    id: '111',
    meta: { parentID: '111' },
    shop: { id: '222', name: 'Official', city: 'Jakarta', tier: 2 },
    price: { number: 50000, range: 'Rp50.000 - Rp75.000' },
  });
  const [r] = searchResultsFromTokopedia([official]);
  assert.equal(r.isOfficialShop, true);
  assert.equal(r.priceMin, 50000 * 100000);
  assert.equal(r.priceMax, 75000 * 100000);

  assert.deepEqual(searchResultsFromTokopedia([fakeProduct({ name: '  ' })]), []);
  assert.deepEqual(
    searchResultsFromTokopedia([fakeProduct({ price: { number: undefined as never } })]),
    [],
  );
  assert.deepEqual(searchResultsFromTokopedia(null), []);
  assert.deepEqual(searchResultsFromTokopedia(undefined), []);
});

test('searchResultsFromTokopedia: falls back to the card id without a parent', () => {
  const [r] = searchResultsFromTokopedia([fakeProduct({ meta: null, id: '999' })]);
  assert.equal(r.itemid, 999);
});

test('buildSearchPath: plain query maps sort and zero-based page', () => {
  const qs = new URLSearchParams(buildSearchPath('laptop', 2, 'price_low').split('?')[1]);
  assert.equal(qs.get('keyword'), 'laptop');
  assert.equal(qs.get('page'), '1');
  assert.equal(qs.get('sortBy'), 'price');
  assert.equal(qs.get('order'), 'asc');
  assert.equal(qs.get('minPrice'), null);
});

test('buildSearchPath: filters become the search page’s own params', () => {
  const path = buildSearchPath('keyboard', 1, 'relevance', {
    minPrice: 200000,
    maxPrice: 500000,
    minRating: 4,
    location: 'DKI Jakarta',
    officialMallOnly: true,
  });
  const qs = new URLSearchParams(path.split('?')[1]);
  assert.equal(qs.get('minPrice'), '200000');
  assert.equal(qs.get('maxPrice'), '500000');
  assert.equal(qs.get('ratingFilter'), '4');
  assert.equal(qs.get('locations'), 'DKI Jakarta');
  assert.equal(qs.get('officialMall'), 'true');
});

test('buildSearchPath: a shop target lists that shop’s catalogue, most popular first', () => {
  assert.equal(
    buildSearchPath({ shop: '123' }, 2, 'popular'),
    '/search?shop=123&page=1&sortBy=pop',
  );
});

test('buildSearchPath: officialMallOnly=false adds no param', () => {
  assert.ok(
    !buildSearchPath('x', 1, 'relevance', { officialMallOnly: false }).includes('officialMall'),
  );
});

test('buildSearchPath: unknown sort falls back to relevance', () => {
  assert.ok(buildSearchPath('mouse', 1, 'bogus').includes('sortBy=relevancy'));
  assert.ok(buildSearchPath('mouse', 3, 'price_low').includes('page=2'));
});

test('resultData: whole-unit prices, matching the advertised output schema', () => {
  const legacy = resultData({
    itemid: 1,
    shopid: '2',
    name: 'Laptop',
    price: 1500000000000,
    priceMin: 1500000000000,
    priceMax: 1800000000000,
    priceBeforeDiscount: 2000000000000,
    currency: 'IDR',
    ratingStar: 4.8,
    sold: 321,
    shopLocation: 'Jakarta',
  });
  assert.deepEqual(z.object(searchShape).shape.results.element.parse(legacy), legacy);
  assert.deepEqual(
    [legacy.price, legacy.priceMax, legacy.priceBeforeDiscount, legacy.sold, legacy.itemId],
    [15000000, 18000000, 20000000, '321', '1'],
  );

  const card = resultData({
    itemid: 3,
    shopid: '4',
    name: 'Mouse',
    price: 30492000000,
    priceWithVoucher: 29577200000,
    soldText: '10RB+ terjual',
  });
  assert.deepEqual(
    [card.price, card.priceMax, card.priceWithVoucher, card.rating, card.sold, card.location],
    [304920, null, 295772, null, '10RB+ terjual', null],
  );
});

test('resultData: a genuine zero priceMin wins over price', () => {
  const d = resultData({
    itemid: 1,
    shopid: '2',
    name: 'Free',
    price: 100000000,
    priceMin: 0,
  } as unknown as Parameters<typeof resultData>[0]);
  assert.equal(d.price, 0);
});

test('formatResultList: a voucher price is shown beside the price everyone pays', () => {
  const withVoucher = {
    itemid: 1,
    shopid: '2',
    name: 'Mouse',
    price: 30492000000,
    priceWithVoucher: 29577200000,
  };
  const plain = { itemid: 2, shopid: '2', name: 'Mouse Biasa', price: 30492000000 };
  const text = formatResultList([withVoucher, plain] as never[], {
    title: 't',
    page: 1,
    limit: 5,
    totalCount: 2,
    nomore: true,
  });
  assert.match(text, /💰 Rp304\.920 \| 🎟 Rp295\.772 with shop voucher/);
  assert.equal(text.match(/with shop voucher/g)?.length, 1);
});
