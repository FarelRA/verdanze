import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CollectedResponse } from '../../src/browser/capture.js';
import {
  buildCategoryTree,
  categoryPath,
  findCategory,
  formatCategories,
  formatCategoryListing,
  recommendItems,
  recommendResult,
} from '../../src/tools/discover/categories.js';
import { formatRecommendations, pdpWidgets } from '../../src/tools/discover/recommendations.js';
import { formatSuggestions, hintFor, hintKeywords } from '../../src/tools/discover/suggestions.js';

const hintPayload = (texts: Array<string | null>) => ({
  data: {
    universe_suggestion_unify: {
      data: texts.map((text) => ({ title: { text } })),
    },
  },
});

test('hintKeywords: completions in Tokopedia’s order, de-duplicated', () => {
  const list = hintKeywords(hintPayload(['mouse wireless', ' mouse wireless silent ', 'mouse wireless', '', null]));
  assert.deepEqual(list, ['mouse wireless', 'mouse wireless silent']);
  assert.deepEqual(hintKeywords({}), []);
});

test('hintFor: picks the response for the whole query, not a keystroke prefix', () => {
  const at = (keyword: string): CollectedResponse => ({
    url: `https://gql.tokopedia.com/graphql/UniverseSuggestionUnifyQuery`,
    postData: JSON.stringify({ variables: { keyword } }),
    json: {},
  });
  const got = [at('m'), at('mouse'), at('mouse wirel')];
  assert.equal(hintFor(got, 'mouse wirel'), got[2]);
  assert.equal(hintFor(got, 'keyboard'), undefined);
});

test('formatSuggestions: numbered list pointing at search_products', () => {
  const out = formatSuggestions('🔥 Trending', ['Airpods 5', 'DJI Pocket 4']);
  assert.ok(out.includes('1. Airpods 5\n2. DJI Pocket 4'));
  assert.ok(out.includes('search_products'));
});

/** A category index cache in the live AllCategoryResp shape. */
const categoryCache = {
  AllCategoryResp1: {
    id: 11044258,
    name: 'Elektronik',
    identifier: 'elektronik',
    child: [{ id: 'AllCategoryResp2' }],
  },
  AllCategoryResp2: {
    id: 11044364,
    name: 'Komputer & Aksesoris',
    identifier: 'komputer-laptop_aksesoris-komputer-laptop',
    child: [{ id: 'AllCategoryResp3' }],
  },
  AllCategoryResp3: {
    id: 11044371,
    name: 'Monitor',
    identifier: 'komputer-laptop_aksesoris-komputer-laptop_monitor',
    child: [],
  },
  SomethingElse9: { id: 1, name: 'Noise' },
};

test('buildCategoryTree: roots are the entries nothing else lists as a child', () => {
  const tree = buildCategoryTree(categoryCache);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].display_name, 'Elektronik');
  assert.equal(tree[0].children?.[0].display_name, 'Komputer & Aksesoris');
  assert.equal(
    tree[0].children?.[0].path,
    'komputer-laptop/aksesoris-komputer-laptop',
  );
});

test('findCategory: finds top-level and nested categories', () => {
  const tree = buildCategoryTree(categoryCache);
  assert.equal(findCategory(tree, 11044364)?.display_name, 'Komputer & Aksesoris');
  assert.equal(findCategory(tree, 100644), undefined);
});

test('categoryPath: the /p/ path Tokopedia uses for its category pages', () => {
  assert.equal(
    categoryPath({ catid: 11044364, display_name: 'Komputer & Aksesoris', path: 'komputer-laptop/aksesoris-komputer-laptop' }),
    '/p/komputer-laptop/aksesoris-komputer-laptop',
  );
});

test('formatCategories: top level with subcategory counts, and one parent’s children', () => {
  const tree = buildCategoryTree(categoryCache);
  const top = formatCategories(tree);
  assert.ok(top.includes('1. Elektronik | 🆔 `11044258` | 1 subcategories'));
  assert.ok(top.includes('Tokopedia category IDs'));
  const sub = formatCategories(tree[0].children ?? [], tree[0]);
  assert.ok(sub.startsWith('🗂 **Elektronik** (`11044258`): 1 subcategories'));
});

const widgetPayload = (recommendations: object[]) => [
  {
    data: {
      productRecommendationWidget: {
        data: [{ title: 'Rekomendasi', recommendation: recommendations }],
      },
    },
  },
];

const widgetCard = (overrides: object = {}) => ({
  idInt: 23638688149,
  name: 'Keyboard Mechanical',
  priceInt: 100000,
  slashedPriceInt: 150000,
  rating: 4.9,
  shop: { id: '276836305', city: 'KOTA JAKARTA BARAT' },
  ...overrides,
});

test('recommendResult: maps a widget card with prices scaled', () => {
  const r = recommendResult(widgetCard());
  assert.ok(r);
  assert.equal(r.itemid, 23638688149);
  assert.equal(r.shopid, '276836305');
  assert.equal(r.shopLocation, 'KOTA JAKARTA BARAT');
  assert.equal(r.price, 100000 * 100000);
  assert.equal(r.priceBeforeDiscount, 150000 * 100000);
  assert.equal(recommendResult({ name: 'No Price' }), null);
  assert.equal(recommendResult(null), null);
});

test('recommendItems: reads widget cards across payloads, de-duplicated', () => {
  const items = recommendItems([
    widgetPayload([widgetCard(), widgetCard({ idInt: 2, name: 'Blue Switch Keyboard' })]),
    widgetPayload([widgetCard()]),
  ]);
  assert.equal(items.length, 2);
  assert.equal(recommendItems([widgetPayload([{ name: 'x' }])]).length, 0);
});

test('formatCategoryListing: total, sort and product entries', () => {
  const items = recommendItems([
    widgetPayload([widgetCard(), widgetCard({ idInt: 2, name: 'Blue Switch Keyboard' })]),
  ]);
  const out = formatCategoryListing(
    { catid: 11044364, display_name: 'Komputer & Aksesoris', path: 'komputer-laptop/aksesoris-komputer-laptop' },
    items.slice(0, 2),
    443,
    'recommended',
  );
  assert.ok(out.includes('**Komputer & Aksesoris** (`11044364`), recommended'));
  assert.ok(out.includes('443 products | showing 2'));
  assert.ok(out.includes('2. **Blue Switch Keyboard'));
});

test('pdpWidgets: splits the PDP feeds by widget, dropping empty ones', () => {
  const payload = [
    {
      data: {
        productRecommendationWidget: {
          data: [
            { title: 'Produk Serupa', recommendation: [widgetCard()] },
            { title: 'Kosong', recommendation: [] },
            { title: 'Dari Toko Ini', recommendation: [widgetCard({ idInt: 9, name: 'ProtoArc EM18' })] },
          ],
        },
      },
    },
  ];
  const widgets = pdpWidgets(payload);
  assert.deepEqual(
    widgets.map((w) => w.title),
    ['Produk Serupa', 'Dari Toko Ini'],
  );
  assert.equal(widgets[1].items[0].name, 'ProtoArc EM18');
});

test('formatRecommendations: titled by kind', () => {
  const items = recommendItems([widgetPayload([widgetCard({ name: 'ProtoArc EM18 Mouse' })])]);
  const sameShop = formatRecommendations(
    'same_shop',
    { shopId: '1432633614', itemId: '51221790595' },
    'ProtoArc EM11',
    items,
  );
  assert.ok(sameShop.startsWith('🧭 **More from the same shop** for "ProtoArc EM11"'));
  const similar = formatRecommendations('similar', { shopId: '1', itemId: '2' }, undefined, items);
  assert.ok(similar.startsWith('🧭 **Similar products** for item `2`'));
});
