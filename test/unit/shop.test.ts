import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatDuration, formatShop, formatShopResult } from '../../src/tools/shop/format.js';

test('formatDuration: minutes, hours, and days without "60 min"', () => {
  assert.equal(formatDuration(20), '1 min');
  assert.equal(formatDuration(600), '10 min');
  assert.equal(formatDuration(3570), '1 h');
  assert.equal(formatDuration(3 * 86400), '3 days');
});

test('formatShop: badges, stats and profile link by username', () => {
  const now = 1790684086 * 1000 + 240 * 1000;
  const text = formatShop(
    {
      shopid: '1166009254',
      name: 'Royal Kludge Official Shop',
      account: { username: 'royalkludge_official' },
      is_official_shop: true,
      rating_star: 4.927,
      item_count: 128,
      follower_count: 9830,
      response_rate: 93,
      response_time: 3570,
      ctime: 1705363200,
      last_active_time: 1790684086,
    },
    now,
  );
  assert.ok(text.startsWith('🏪 **Royal Kludge Official Shop** [Official Store]'));
  assert.ok(text.includes('⭐ Shop rating: 4.93'));
  assert.ok(text.includes('💬 Chat response: 93% (within ~1 h)'));
  assert.ok(text.includes('📅 Joined: 2024-01-16'));
  assert.ok(text.includes('🕒 Last active: 4 min ago'));
  assert.ok(text.includes('/royalkludge_official'));
  assert.ok(!text.includes('\n\n\n'), 'no doubled blank lines from omitted rows');
});

test('formatShopResult: name, badges, stats, and the location from its listings', () => {
  const text = formatShopResult(
    {
      shopid: '37146675',
      username: 'logitechstore',
      shopname: 'Logitech Official Shop',
      follower_count: 674596,
      products: 175,
      shop_rating: 4.913602,
      response_rate: 99,
      response_time: 4944,
      is_official_shop: true,
      items: [{ item_basic: {} }, { item_basic: { shop_location: 'KOTA JAKARTA PUSAT' } }],
    },
    1,
  );
  assert.equal(
    text,
    [
      '1. **Logitech Official Shop** [Official Store] · @logitechstore',
      '   ⭐ 4.9 | 👥 674.596 followers | 📦 175 products | 💬 99% response (~1 h) | 📍 KOTA JAKARTA PUSAT',
      '   🆔 Shop ID: `37146675` | 🔗 https://www.tokopedia.com/logitechstore',
    ].join('\n'),
  );
});

test('formatShopResult: a bare shop still gets a name and a working link', () => {
  assert.equal(
    formatShopResult({ shopid: '9' }, 3),
    '3. **Shop 9**\n   🆔 Shop ID: `9` | 🔗 https://www.tokopedia.com/shop/9',
  );
});

test('formatShop: a bare shop still gets an id and a profile link', () => {
  const text = formatShop({ shopid: '9', name: 'Bare Shop' }, 1790684086000);
  assert.ok(text.includes('🏪 **Bare Shop**'));
  assert.ok(text.includes('Shop ID: `9`'));
  assert.ok(text.includes('https://www.tokopedia.com/shop/9'));
  assert.ok(!text.includes('⭐'));
  assert.ok(!text.includes('📅'));
  assert.ok(!text.includes('🏖'));
});

test('formatShop: vacation, extra badges, response without time, long about text', () => {
  const text = formatShop(
    {
      shopid: '9',
      name: 'Full Shop',
      is_preferred_plus_seller: true,
      is_verified: true,
      response_rate: 50,
      vacation: true,
      description: 'word '.repeat(200),
    },
    1790684086000,
  );
  assert.ok(text.includes('[Star+, Verified]'));
  assert.ok(text.includes('💬 Chat response: 50%\n'));
  assert.ok(text.includes('🏖 On vacation'));
  assert.ok(!text.includes('truncated here'));
  assert.ok(text.split('word').length - 1 >= 200, 'the long about text renders in full');
});

test('formatShopResult: response rate without a time, blank shopname falls back', () => {
  const rated = formatShopResult({ shopid: '9', response_rate: 80, ps_plus: true }, 1);
  assert.ok(rated.includes('[Star+]'));
  assert.ok(rated.includes('💬 80% response'));
  assert.ok(!rated.includes('followers'));

  const named = formatShopResult({ shopid: '9', username: 'u9', shopname: '  ' }, 2);
  assert.ok(named.startsWith('2. **u9** · @u9'));
});

