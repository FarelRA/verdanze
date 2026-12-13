import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import {
  collectIndexedList,
  findInComponents,
  findPdpMainInfoPrefix,
  hasUnresolvedRef,
  objectAt,
  resolveJson,
  resolveRef,
} from '../../src/api/apolloCache.js';
import { loadPageCache } from '../../src/api/pageCache.js';
import { assemblePdp, pdpVariants } from '../../src/api/pdp.js';
import {
  extractBreadcrumb,
  extractCampaign,
  extractDescription,
  extractMedia,
  extractSpecs,
  findBasicInfo,
} from '../../src/api/productPage.js';
import { extractVariants } from '../../src/api/variantExtractor.js';
import { normalizeNotification } from '../../src/tools/account/notifications.js';
import { succeeded } from '../../src/tools/actions/toggle.js';
import { FakeEl } from '../helpers/fake-dom.js';

test('apolloCache: prefix, refs, json wrappers and indexed lists', () => {
  const cache = {
    'ROOT.pdpMainInfo(x).components.0.data.0.variant': { isVariant: true },
    'ROOT.pdpMainInfo(x).components.0.data.0.content.0': { title: 'Brand', subtitle: 'Logi' },
    'ROOT.pdpMainInfo(x).components.0.data.0.content.1': { title: 'Kondisi', subtitle: 'Baru' },
    'ROOT.pdpMainInfo(x).components.1.data.0.productDetailDescription': { content: 'Desc' },
    target1: { name: 'Resolved' },
  };
  const prefix = findPdpMainInfoPrefix(cache);
  assert.equal(prefix, 'ROOT.pdpMainInfo(x)');
  assert.equal(findPdpMainInfoPrefix({}), null);
  assert.equal(findPdpMainInfoPrefix({ 'x.pdpMainInfo': {} }), null);

  assert.deepEqual(resolveRef({ type: 'id', id: 'target1' }, cache), { name: 'Resolved' });
  assert.deepEqual(resolveRef({ type: 'id', id: 'missing' }, cache), { type: 'id', id: 'missing' });
  assert.deepEqual(resolveRef({ inline: 1 }, cache), { inline: 1 });
  assert.equal(resolveRef(null, cache), null);

  assert.deepEqual(resolveJson({ type: 'json', json: [1, 2] }), [1, 2]);
  assert.deepEqual(resolveJson({ json: [1] }), []);
  assert.deepEqual(resolveJson(null), []);

  assert.equal(hasUnresolvedRef({ type: 'id', id: 'x' }), true);
  assert.equal(hasUnresolvedRef({ type: 'json', json: [] }), false);
  assert.equal(hasUnresolvedRef(null), false);

  assert.deepEqual(objectAt(cache, 'target1'), { name: 'Resolved' });
  assert.equal(objectAt(cache, 'nope'), null);
  assert.equal(objectAt({ a: [1] }, 'a'), null);

  assert.deepEqual(findInComponents(cache, prefix as string, 'productDetailDescription'), {
    content: 'Desc',
  });
  assert.equal(findInComponents(cache, prefix as string, 'missing'), null);
  assert.deepEqual(
    collectIndexedList(cache, prefix as string, 'content').map((r) => r.title),
    ['Brand', 'Kondisi'],
  );
  assert.deepEqual(collectIndexedList(cache, prefix as string, 'media'), []);
});

test('productPage extractors over a component cache', () => {
  const cache = {
    pdpBasicInfo42: { productID: '111', shopID: '222', shopName: 'Logi' },
    pdpCategory7: {
      detail: [
        { type: 'id', id: 'crumb1' },
        { name: 'NoUrl' },
        { id: '2', name: 'Mouse', breadcrumbURL: 'https://www.tokopedia.com/p/mouse' },
      ],
    },
    crumb1: { id: '1', name: 'Elektronik', breadcrumbURL: 'https://www.tokopedia.com/p/elektronik' },
    'pdpMainInfoX.components.0.data.0.content.0': { title: 'Brand', subtitle: 'Logi' },
    'pdpMainInfoX.components.0.data.0.content.1': { title: '', subtitle: 'Blank' },
    'pdpMainInfoX.components.0.data.0.media.0': {
      type: 'video',
      URLOriginal: '',
      URLThumbnail: 'https://img/t.jpg',
      videoUrl: 'https://vid/v.mp4',
    },
    'pdpMainInfoX.components.0.data.0.productDetailDescription': { content: '  Full text  ' },
    'pdpMainInfoX.components.0.data.0.campaign': {
      campaignID: '55',
      campaignTypeName: 'Flash',
      percentageAmount: 50,
      originalPrice: 200,
      discountedPrice: 100,
      stock: 5,
      originalStock: 100,
      stockSoldPercentage: 95,
      startDate: '2026-01-01',
      isActive: true,
    },
    'pdpMainInfoX.components.1.data.0.thematicCampaign': { campaignName: '9.9' },
    'pdpMainInfoX.components.1.data.0.isCashback': { percentage: 5 },
  };
  assert.equal(findBasicInfo(cache)?.key, 'pdpBasicInfo42');
  assert.equal(findBasicInfo({}), null);
  assert.equal(findBasicInfo({ pdpBasicInfo1: null }), null);

  assert.equal(extractDescription(cache), 'Full text');
  assert.equal(extractDescription({}), null);
  assert.deepEqual(extractSpecs(cache), [{ title: 'Brand', value: 'Logi', url: '' }]);
  assert.deepEqual(extractSpecs({}), []);
  assert.deepEqual(extractMedia(cache), [
    {
      type: 'video',
      url: 'https://img/t.jpg',
      thumbnail: 'https://img/t.jpg',
      videoUrl: 'https://vid/v.mp4',
    },
  ]);
  assert.deepEqual(extractBreadcrumb(cache), [
    { id: '1', name: 'Elektronik', url: 'https://www.tokopedia.com/p/elektronik' },
    { id: '2', name: 'Mouse', url: 'https://www.tokopedia.com/p/mouse' },
  ]);
  assert.deepEqual(extractBreadcrumb({}), []);
  assert.equal(extractCampaign(cache)?.campaignName, 'Flash');
  assert.equal(extractCampaign(cache)?.thematicName, '9.9');
  assert.equal(extractCampaign(cache)?.cashbackPercentage, 5);
  assert.equal(
    extractCampaign({
      ...cache,
      'pdpMainInfoX.components.0.data.0.campaign': { campaignID: '0' },
    }),
    null,
  );
  assert.equal(extractCampaign({}), null);
});

test('variantExtractor: axes, skus, refs and unresolved stock', () => {
  const cache = {
    'pdpMainInfoX.components.0.data.0.variant': { isVariant: true, parentID: '109' },
    'pdpMainInfoX.components.0.data.0.variants.0': {
      name: 'Warna',
      identifier: 'warna',
      option: [
        { type: 'id', id: 'opt1' },
        { productVariantOptionID: '20', value: 'White', hex: '#fff', stock: 0 },
        'junk',
      ],
    },
    opt1: { productVariantOptionID: '10', value: 'Black', hex: '#000' },
    'pdpMainInfoX.components.0.data.0.children.0': {
      productID: '111',
      price: 100,
      slashPriceFmt: 'Rp200',
      stock: { type: 'id', id: 'stock1' },
      picture: { type: 'id', id: 'pic1' },
      campaignInfo: { type: 'id', id: 'camp1' },
      optionID: { type: 'json', json: ['10'] },
      optionName: { type: 'json', json: ['Black'] },
    },
    stock1: { stock: '7', isBuyable: true },
    pic1: { url: 'https://img/b.jpg' },
    camp1: { discountPercentage: 50 },
    'pdpMainInfoX.components.0.data.0.children.1': {
      productID: '112',
      price: 120,
      stock: { type: 'id', id: 'unresolved' },
      optionID: { type: 'json', json: ['20'] },
      optionName: { type: 'json', json: ['White'] },
    },
  };
  const summary = extractVariants(cache, '111');
  assert.equal(summary.hasVariants, true);
  assert.equal(summary.parentId, '109');
  assert.equal(summary.priceVariesByVariant, true);
  assert.equal(summary.axes[0].options.length, 2);
  assert.equal(summary.axes[0].options[0].value, 'Black');
  const [first, second] = summary.skus;
  assert.equal(first.stock, '7');
  assert.equal(first.isBuyable, true);
  assert.equal(first.discountPercentage, 50);
  assert.equal(first.imageUrl, 'https://img/b.jpg');
  assert.equal(second.stock, null, 'unresolved stock ref reads as no stock data');
  assert.equal(second.isBuyable, false);

  assert.equal(extractVariants({}, '111').hasVariants, false);
  const noData = extractVariants(
    { 'pdpMainInfoX.components.0.data.0.variant': { isVariant: true, parentID: '109' } },
    '111',
  );
  assert.equal(noData.hasVariants, true);
  assert.equal(noData.parentId, '109');
  assert.deepEqual(noData.skus, []);

  const { summary: pdpSummary, tiers, models } = pdpVariants(cache, '111');
  assert.equal(pdpSummary.parentId, '109');
  assert.deepEqual(tiers, [{ name: 'Warna', options: ['Black', 'White'] }]);
  assert.equal(models[0].price, 100 * 100000);
  assert.equal(models[0].has_stock, true);
  assert.equal(models[1].has_stock, false);
  assert.deepEqual(models[0].extinfo?.tier_index, [0]);
});

function pdpCache() {
  return {
    pdpBasicInfo1: {
      productID: '111',
      shopID: '222',
      shopName: 'Logi Official',
      condition: 'USED',
    },
    '$pdpBasicInfo1.stats': { rating: 4.5, countReview: 100, countTalk: 3 },
    '$pdpBasicInfo1.txStats': { countSold: 42, itemSoldFmt: '42 terjual' },
    'pdpMainInfoX.components.0.data.0.price': { value: 100, slashPriceFmt: 'Rp200' },
    'pdpMainInfoX.components.0.data.0.variant': { isVariant: false },
    'pdpMainInfoX.components.0.data.0.content.0': { title: 'Brand', subtitle: 'Logi' },
  };
}

test('assemblePdp: title tidy-up, refs, ranged prices and shipping variants', () => {
  const base = {
    cacheObj: pdpCache(),
    meta: {
      'og:title': 'Mouse Wireless di Logi Official | Tokopedia',
      'product:price:amount': '100',
      'twitter:data2': 'Jakarta',
      'og:description': 'Meta desc',
    },
    rating: undefined,
    secondary: {
      data: {
        pdpMainInfo: {
          data: {
            shopInfo: { name: 'Logi Official', rating: 4.9, shopTier: 2 },
            shippingInfo: {
              shipFrom: 'Jakarta',
              shippingFee: 'Rp9.000',
              freeShipping: true,
              freeShippingMinSpend: 'Rp150.000',
              channels: [{ name: 'Reguler', estimate: 'tomorrow' }],
            },
          },
        },
      },
    },
    wishlisted: true,
  };
  const data = assemblePdp(base).data;
  assert.equal(data?.item?.title, 'Mouse Wireless');
  assert.equal(data?.item?.condition, 2);
  assert.equal(data?.item?.is_official_shop, true);
  assert.equal(data?.item?.historical_sold, 42);
  assert.equal(data?.product_review?.liked, true);
  assert.equal(data?.product_review?.total_rating_count, 100);
  assert.equal(data?.shop_detailed?.rating_star, 4.9);
  assert.equal(data?.product_shipping?.shipping_fee_info?.price?.single_value, 9000 * 100000);
  assert.equal(data?.product_shipping?.free_shipping?.min_spend?.single_value, 150000 * 100000);

  // No secondary/shipping block at all, slash price from the component.
  const bare = assemblePdp({ ...base, secondary: undefined, wishlisted: undefined });
  assert.equal(bare.data?.product_price?.price_before_discount?.single_value, 200 * 100000);
  assert.equal(bare.data?.product_shipping?.shipping_fee_info, undefined);
  assert.equal(bare.data?.product_review?.liked, undefined);

  // Empty cache: no basic info, meta carries the price.
  const empty = assemblePdp({
    cacheObj: {},
    meta: { 'og:title': 'Solo | Tokopedia', 'product:price:amount': '55' },
    rating: undefined,
    secondary: undefined,
    wishlisted: undefined,
  });
  assert.equal(empty.data?.item?.title, 'Solo');
  assert.equal(empty.data?.item?.item_id, 0);
});

test('notification normalisation: title objects, times and order ids', () => {
  const fromTitleObj = normalizeNotification({
    title: { text: 'Shipped' },
    body: 'On its way',
    time: 1790679600,
    orderID: 'ord-1',
    type: 'order',
  });
  assert.equal(fromTitleObj.title, 'Shipped');
  assert.equal(fromTitleObj.unix, 1790679600);
  assert.equal(fromTitleObj.orderId, 'ord-1');

  const fromMs = normalizeNotification({ subject: 'Hi', content: 'Body', timestamp: 1790679600000 });
  assert.equal(fromMs.title, 'Hi');
  assert.equal(fromMs.unix, 1790679600);

  const fromText = normalizeNotification({ headline: 'Yo', message: 'M', date: '3 Nov 2026' });
  assert.equal(fromText.dateText, '3 Nov 2026');
  assert.equal(fromText.unix, undefined);

  const empty = normalizeNotification({});
  assert.equal(empty.title, '');
  assert.equal(empty.orderId, undefined);
});

test('toggle.succeeded: batched entries, errors and numbers', () => {
  const resp = (json: unknown) => ({ url: 'u', postData: '', json });
  assert.equal(succeeded(resp([{ data: { ok: 1 } }])), true);
  assert.equal(succeeded(resp([{ errors: [{ message: 'x' }] }])), false);
  assert.equal(succeeded(resp({ error: 5 })), false);
  assert.equal(succeeded(resp({ error: 0 })), true);
  assert.equal(succeeded(undefined), false);
});

test('loadPageCache: picks the largest __cache script, skips strings braces', async () => {
  const pageWith = (scripts: string[]) => {
    const body = new FakeEl('body', {}, scripts.map((s) => new FakeEl('script', {}, [s])));
    (globalThis as { document?: unknown }).document = { querySelectorAll: (s: string) => (s === 'script' ? body.querySelectorAll('script') : []) };
    return {
      evaluate: async (fn: (arg?: unknown) => unknown) => fn(undefined),
    } as unknown as Page;
  };
  try {
    assert.equal(await loadPageCache(pageWith(['no cache here'])), null);
    assert.deepEqual(
      await loadPageCache(pageWith(['window.__cache = {"a":{"b":"}"}}'])),
      { a: { b: '}' } },
      'braces inside strings do not end the object early',
    );
    const picked = await loadPageCache(
      pageWith(['window.__cache = {"small":1}', 'window.__cache = {"big":2,"nested":{"x":"}"}}']),
    );
    assert.deepEqual(picked, { big: 2, nested: { x: '}' } });
    assert.equal(await loadPageCache(pageWith(['window.__cache = {broken'])), null);
  } finally {
    delete (globalThis as { document?: unknown }).document;
  }
});
