import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PdpModel } from '../../src/api/types/product.js';
import { buildVariantRows, stockLabel } from '../../src/tools/variants/stock.js';
import { fakeModels } from '../helpers/fixtures.js';

test('buildVariantRows: maps model id, name and prices', () => {
  const [a, b] = buildVariantRows(fakeModels());
  assert.equal(a.modelId, 139145426356);
  assert.equal(a.name, '200w 25 000mAh');
  assert.equal(a.price, 26900000);
  assert.equal(a.priceBeforeDiscount, 74750000);
  assert.equal(b.modelId, 139145426358);
});

test('buildVariantRows: falls back to has_stock when no counts were gathered', () => {
  const [a, b] = buildVariantRows(fakeModels());
  assert.equal(a.stock, undefined);
  assert.equal(a.inStock, true);
  assert.equal(b.inStock, false);
});

test('buildVariantRows: folds in exact counts keyed by variant name', () => {
  const stock = new Map([
    ['200w 25 000mAh', 229],
    ['100w 12 000mAh', 244],
  ]);
  const [a, b] = buildVariantRows(fakeModels(), stock);
  assert.equal(a.stock, 229);
  assert.equal(b.stock, 244);
});

test('buildVariantRows: a variant missing from the stock map keeps availability only', () => {
  const [a, b] = buildVariantRows(fakeModels(), new Map([['200w 25 000mAh', 229]]));
  assert.equal(a.stock, 229);
  assert.equal(b.stock, undefined);
  assert.equal(b.inStock, false);
});

test('buildVariantRows: zero stock is reported, not treated as missing', () => {
  const [a] = buildVariantRows(fakeModels(), new Map([['200w 25 000mAh', 0]]));
  assert.equal(a.stock, 0, '0 must survive: a sold-out count is real data');
});

test('buildVariantRows: carries the pre-order flag', () => {
  const [a, b] = buildVariantRows(fakeModels());
  assert.equal(a.isPreOrder, false);
  assert.equal(b.isPreOrder, true);
});

test('buildVariantRows: handles a listing with no models', () => {
  assert.deepEqual(buildVariantRows(null), []);
  assert.deepEqual(buildVariantRows(undefined), []);
  assert.deepEqual(buildVariantRows([]), []);
});

test('buildVariantRows: exact zero stock stays zero, before-discount passes through', () => {
  const rows = buildVariantRows(
    [
      { model_id: 1, name: 'A', price: 100000, price_before_discount: 200000, has_stock: true },
      { model_id: 2, name: 'B', price: 100000 },
    ] as unknown as PdpModel[],
    new Map([['A', 0]]),
  );
  assert.equal(rows[0].stock, 0);
  assert.equal(rows[0].priceBeforeDiscount, 200000);
  assert.equal(rows[1].stock, undefined);
  assert.equal(rows[1].inStock, undefined);
});

test('stockLabel: exact counts, availability, and unknown', () => {
  assert.equal(stockLabel({ modelId: 1, name: 'A', price: 1, stock: 12 }), '📦 12 in stock');
  assert.equal(stockLabel({ modelId: 1, name: 'A', price: 1, stock: 0 }), '❌ Out of stock');
  assert.equal(stockLabel({ modelId: 1, name: 'A', price: 1, inStock: true }), '✅ In stock');
  assert.equal(stockLabel({ modelId: 1, name: 'A', price: 1, inStock: false }), '❌ Out of stock');
  assert.equal(stockLabel({ modelId: 1, name: 'A', price: 1 }), '📦 Stock unknown');
});
