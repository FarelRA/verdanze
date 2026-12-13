import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { envMs } from '../../src/utils/env.js';
import {
  amount,
  asNumber,
  asText,
  formatCount,
  formatDateTime,
  formatPrice,
  formatPriceRange,
  truncate,
} from '../../src/utils/format.js';

test('formatPrice: divides by 100000 and formats IDR with Rp prefix', () => {
  assert.equal(formatPrice(15000000000, 'IDR'), 'Rp150.000');
});

test('formatPrice: rounds fractional amounts', () => {
  assert.equal(formatPrice(15000050000, 'IDR'), 'Rp150.001');
});

test('formatPrice: renders MYR with RM and two decimals', () => {
  // RM225.55. Rounding to whole units here would silently drop sen.
  assert.equal(formatPrice(22555000, 'MYR'), 'RM225.55');
});

test('formatPrice: renders SGD with S$ and two decimals', () => {
  assert.equal(formatPrice(1999000, 'SGD'), 'S$19.99');
});

test('formatPrice: renders TWD with NT$ and no decimals', () => {
  assert.equal(formatPrice(50000000, 'TWD'), 'NT$500');
});

test('formatPrice: THB and PHP show decimals only when the amount has them', () => {
  assert.equal(formatPrice(129000000, 'THB'), '฿1,290');
  assert.equal(formatPrice(1250000, 'THB'), '฿12.5');
  assert.equal(formatPrice(129900000, 'PHP'), '₱1,299');
});

test('formatPrice: VND has no decimals, BRL always two with a decimal comma', () => {
  assert.equal(formatPrice(1500000000, 'VND'), '₫15.000');
  assert.equal(formatPrice(1990000, 'BRL'), 'R$19,90');
});

test('formatPrice: falls back to "CURRENCY amount" for an unmapped currency', () => {
  assert.equal(formatPrice(500000000, 'USD'), 'USD 5.000');
});

test('formatDateTime: renders in the given storefront timezone', () => {
  // 2026-09-29 11:00 UTC is 18:00 in Jakarta.
  // The month abbreviation ("Sep"/"Sept") varies with the runtime's ICU data.
  assert.match(formatDateTime(1790679600, true, 'Asia/Jakarta'), /^29 Sept? 2026, 18:00$/);
  assert.match(formatDateTime(1790679600, false, 'Asia/Jakarta'), /^29 Sept?,? 18:00$/);
  assert.match(formatDateTime(1790679600, false, 'America/Sao_Paulo'), /^29 Sept?,? 08:00$/);
});

test('counts follow the storefront locale, not a hardcoded Indonesian one', () => {
  assert.equal(formatCount(2634), '2.634');
  // LOCALE is fixed at import, so another locale needs another process.
  const script =
    "import { sellerLines } from './src/tools/product/sections.ts';" +
    "console.log(sellerLines({ shopid: '1', name: 'S', follower_count: 2634 }).join(' '));";
  const out = execFileSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', script],
    {
      env: { ...process.env, VERDANZE_LOCALE: 'en-US' },
      encoding: 'utf8',
    },
  );
  assert.match(out, /2,634 followers/);
});

test('envMs: a duration setting falls back unless it is a usable number', () => {
  assert.equal(envMs(undefined, 300000), 300000);
  assert.equal(envMs('', 300000), 300000);
  assert.equal(envMs('soon', 300000), 300000);
  assert.equal(envMs('-5', 300000), 300000);
  assert.equal(envMs('0', 300000), 0, '0 is a real setting: it turns the feature off');
  assert.equal(envMs(' 60000 ', 300000), 60000);
  // A stock budget under ~10s cannot even finish the page load.
  assert.equal(envMs('500', 50000, 10000), 50000);
  assert.equal(envMs('240000', 50000, 10000), 240000);
  // setTimeout fires at once for a longer delay.
  assert.equal(envMs('99999999999', 1), 2 ** 31 - 1);
});

test('formatPriceRange: single price unless genuine distinct bounds', () => {
  assert.equal(formatPriceRange(10000000000, 10000000000, 10000000000, 'IDR'), 'Rp100.000');
  assert.equal(formatPriceRange(10000000000, -1, -1, 'IDR'), 'Rp100.000');
  assert.equal(
    formatPriceRange(10000000000, 9000000000, 11000000000, 'IDR'),
    'Rp90.000 to Rp110.000',
  );
});

test('amount/asText/asNumber: coercion edges', () => {
  assert.equal(amount('250000000'), 2500);
  assert.equal(amount(-5), null);
  assert.equal(amount({}), null);
  assert.equal(asText(42), '42');
  assert.equal(asText({}), null);
  assert.equal(asText('  '), null);
  assert.equal(asNumber('12.5'), 12.5);
  assert.equal(asNumber(true), null);
  assert.equal(asNumber(undefined), null);
});

test('truncate: exact length untouched, longer gets an ellipsis', () => {
  assert.equal(truncate('12345', 5), '12345');
  assert.equal(truncate('123456', 5), '12345…');
});

