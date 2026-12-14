import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolvePdpUrl } from '../../src/tools/product.js';
import {
  parseProductRef,
  parseProductUrl,
  rememberShopDomain,
  requireProductIds,
  resolveShopDomain,
} from '../../src/tools/shared.js';
import { ToolError } from '../../src/utils/errors.js';

test('parseProductUrl: parses /product/<shopid>/<itemid> form', () => {
  assert.deepEqual(parseProductUrl('https://www.tokopedia.com/product/78730497/47060432055'), {
    shopId: '78730497',
    itemId: '47060432055',
  });
});

test('parseProductUrl: parses "-i.<shopid>.<itemid>" slug form', () => {
  assert.deepEqual(
    parseProductUrl('https://www.tokopedia.com/Some-Product-Name-i.78730497.47060432055'),
    { shopId: '78730497', itemId: '47060432055' },
  );
});

test('parseProductUrl: returns null for an unrelated URL', () => {
  assert.equal(parseProductUrl('https://www.tokopedia.com/'), null);
});

test('requireProductIds: both ids win over a URL; a lone id is rejected even with one', () => {
  const url = 'https://www.tokopedia.com/product/3/4';
  assert.deepEqual(requireProductIds({ shopId: '1', itemId: '2', url }), {
    shopId: '1',
    itemId: '2',
  });
  assert.deepEqual(requireProductIds({ url }), { shopId: '3', itemId: '4' });
  assert.throws(() => requireProductIds({ itemId: '2', url }), ToolError);
  assert.throws(() => requireProductIds({ shopId: '1', url }), ToolError);
});

test('requireProductIds: rejects input that identifies no product', () => {
  assert.throws(() => requireProductIds({}), ToolError);
  assert.throws(() => requireProductIds({ shopId: '1' }), ToolError);
  assert.throws(() => requireProductIds({ url: 'https://www.tokopedia.com/discovery/deals' }), ToolError);
});

test('parseProductRef: a "shopId/itemId" pair or any product URL', () => {
  const ids = { shopId: '78730497', itemId: '47060432055' };
  assert.deepEqual(parseProductRef('78730497/47060432055'), ids);
  assert.deepEqual(parseProductRef(' 78730497 . 47060432055 '), ids);
  assert.deepEqual(parseProductRef('https://www.tokopedia.com/product/78730497/47060432055'), ids);
  assert.deepEqual(parseProductRef('https://www.tokopedia.com/Mouse-i.78730497.47060432055?sp=1'), ids);
  assert.equal(parseProductRef('47060432055'), null);
  assert.equal(parseProductRef('mouse wireless'), null);
});

test('resolvePdpUrl: a url wins; numeric ids alone cannot open a Tokopedia PDP', () => {
  const url = 'https://www.tokopedia.com/toko/mouse-wireless-123';
  assert.equal(resolvePdpUrl({ url }), url);
  assert.equal(resolvePdpUrl({ url, shopId: '1', itemId: '2' }), url);
  assert.throws(() => resolvePdpUrl({ shopId: '1', itemId: '2' }), /cannot open a product by numeric ID/);
  assert.throws(() => resolvePdpUrl({}), /provide the product `url`/);
  assert.throws(() => resolvePdpUrl({ shopId: '1' }), /provide the product `url`/);
});

test('shop domain map: remembered domains resolve, unknown shops throw guidance', () => {
  rememberShopDomain('7494007749082449870', 'unitech-indonesia');
  assert.equal(resolveShopDomain('7494007749082449870'), 'unitech-indonesia');
  rememberShopDomain(7494007749082449870, 'unitech-again');
  assert.equal(resolveShopDomain('7494007749082449870'), 'unitech-indonesia', 'unsafe numeric ids are not stored');
  rememberShopDomain(424242, 'some-shop');
  assert.equal(resolveShopDomain('424242'), 'some-shop');
  assert.throws(() => resolveShopDomain('987654'), /not known yet/);
});

import { fuzzyMatch, knownShopDomains, normText } from '../../src/tools/shared.js';

test('fuzzyMatch: exact, containment, typo and no-match cases', () => {
  assert.equal(fuzzyMatch('jakarta selatan', ['DKI Jakarta', 'Jakarta Selatan', 'Bandung']), 'Jakarta Selatan');
  assert.equal(fuzzyMatch('  JAKARTA   Selatan ', ['Jakarta Selatan']), 'Jakarta Selatan');
  assert.equal(fuzzyMatch('jakarta', ['DKI Jakarta']), 'DKI Jakarta');
  assert.equal(fuzzyMatch('jakarata', ['Jakarta']), 'Jakarta', 'small typo still matches');
  assert.equal(fuzzyMatch('atlantis', ['Jakarta', 'Bandung']), null);
  assert.equal(fuzzyMatch('', ['Jakarta']), null);
  assert.equal(normText('  Kota—Jakarta!! '), 'kota jakarta');
});

test('knownShopDomains: lists remembered shops', () => {
  rememberShopDomain('555111', 'toko-555');
  assert.ok(knownShopDomains().some((k) => k.shopId === '555111' && k.domain === 'toko-555'));
});
