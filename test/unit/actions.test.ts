import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CollectedResponse } from '../../src/browser/capture.js';
import { formatShopVouchers, shopVouchersFrom } from '../../src/tools/actions/shop-vouchers.js';

const collected = (vouchers: object[]): CollectedResponse[] => [
  {
    url: 'https://gql.tokopedia.com/graphql/VoucherListQuery',
    postData: '',
    json: [{ data: { getPublicMerchantVoucherList: { vouchers } } }],
  },
];

test('shopVouchersFrom / formatShopVouchers: lists vouchers and marks claimed ones', () => {
  const vouchers = shopVouchersFrom(
    collected([
      {
        promotionid: 1,
        voucher_code: 'A',
        discount_value: 53900,
        min_spend: 539000,
      },
      {
        promotionid: 2,
        voucher_code: 'B',
        discount_value: 1000,
        is_claimed_before: true,
      },
      { promotionid: 3 }, // no code: not claimable by code, skipped
    ]),
  );
  assert.equal(vouchers.length, 2);
  const out = formatShopVouchers('9', vouchers);
  assert.ok(out.includes('**Rp53.900 off** | code `A`'));
  assert.ok(out.includes('min. spend Rp539.000'));
  assert.ok(out.split('\n').find((l) => l.includes('code `B`')) !== undefined);
  assert.ok(out.includes('✅ claimed'));
  assert.ok(formatShopVouchers('9', []).includes('no claimable vouchers'));
});

test('shopVouchersFrom: de-duplicates by code across responses', () => {
  const vouchers = shopVouchersFrom([
    ...collected([{ voucher_code: 'A', discount_value: 1000 }]),
    ...collected([{ voucher_code: 'A', discount_value: 2000 }]),
  ]);
  assert.equal(vouchers.length, 1);
  assert.equal(vouchers[0].discount_value, 1000 * 100000);
});

test('formatShopVouchers: a known shop domain makes the shop URL', () => {
  const out = formatShopVouchers('9', [{ promotionid: 1, voucher_code: 'A' }], 'tokoku');
  assert.ok(out.includes('🔗 https://www.tokopedia.com/tokoku'));
});
