import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatOrderDetail } from '../../src/tools/account/detail.js';
import { formatNotification } from '../../src/tools/account/notifications.js';
import {
  collectOrders,
  formatOrder,
  humanizeLabel,
  normalizeOrder,
} from '../../src/tools/account/orders.js';
import { voucherBenefit, vouchersFromPayload } from '../../src/tools/account/vouchers.js';

/** One raw order in the live GetOrderHistory shape (uohOrders.orders[].shops[].shops detail items). */
export function fakeOrder(id: string) {
  return {
    verticalID: id,
    orderStatus: 'Berhasil',
    totalAmount: 589000,
    shops: [
      {
        shopName: 'iconcomp',
        items: [
          {
            productName: 'NVME 256GB',
            variantName: 'Hitam',
            productID: 5,
            shopID: 1,
            quantity: 1,
            price: 650000,
          },
        ],
      },
    ],
  };
}

test('humanizeLabel: passes human-readable statuses through, unknowns read Unknown', () => {
  assert.equal(humanizeLabel('Berhasil'), 'Berhasil');
  assert.equal(humanizeLabel('label_order_completed'), 'Order completed');
  assert.equal(humanizeLabel(undefined), 'Unknown');
});

test('collectOrders: reads GetOrderHistory pages and de-duplicates by order id', () => {
  const orders = collectOrders([
    {
      url: 'https://gql.tokopedia.com/graphql/GetOrderHistory',
      postData: '',
      json: [{ data: { uohOrders: { orders: [fakeOrder('ord-1'), fakeOrder('ord-2')] } } }],
    },
    {
      url: 'https://gql.tokopedia.com/graphql/GetOrderHistory',
      postData: '',
      json: [{ data: { uohOrders: { orders: [fakeOrder('ord-2'), fakeOrder('ord-3')] } } }],
    },
    {
      url: 'https://gql.tokopedia.com/graphql/Unrelated',
      postData: '',
      json: [{ data: { uohOrders: { orders: [fakeOrder('ord-9')] } } }],
    },
  ]);
  assert.deepEqual(
    orders.map((o) => o.orderId),
    ['ord-1', 'ord-2', 'ord-3'],
  );
});

test('normalizeOrder: shops, items and totals', () => {
  const o = normalizeOrder(fakeOrder('ord-7'));
  assert.equal(o.orderId, 'ord-7');
  assert.equal(o.status, 'Berhasil');
  assert.equal(o.totalRaw, 589000 * 100000);
  assert.equal(o.shops[0].name, 'iconcomp');
  assert.equal(o.shops[0].items[0].name, 'NVME 256GB');
  assert.equal(o.shops[0].items[0].priceRaw, 650000 * 100000);
});

test('formatOrder: status, shop, items and total', () => {
  const out = formatOrder(normalizeOrder(fakeOrder('ord-7')), 1);
  assert.ok(out.startsWith('1. **Order `ord-7`** · Berhasil'));
  assert.ok(out.includes('🏪 iconcomp'));
  assert.ok(out.includes('• NVME 256GB (Hitam) × 1 · Rp650.000'));
  assert.ok(out.includes('💰 Total: Rp589.000'));
});

test('formatOrderDetail: timeline, payment and totals, never the address or phone', () => {
  const out = formatOrderDetail({
    orderId: 'ord-9',
    orderSn: 'SN1',
    status: 'Berhasil',
    items: [
      {
        name: 'NVME 256GB',
        model_name: 'Hitam',
        item_id: 5,
        shop_id: 1,
        amount: 1,
        priceRaw: 650000 * 100000,
      },
    ],
    subtotal: 589000,
    totalPaid: 589000,
    paymentChannel: 'QRIS',
    timeline: [{ label: 'Pesanan selesai', at: '2026-11-03', unix: 1793679600 }],
    courier: 'Anteraja Sameday',
    trackingNumbers: ['TRK1'],
    trackingEvents: [{ at: '2026-11-03', description: 'Delivered.' }],
  });
  assert.ok(out.includes('**Order `ord-9`** (SN1)'));
  assert.ok(out.includes('📌 Status: Berhasil'));
  assert.ok(out.includes('💰 Total paid: Rp589.000'));
  assert.ok(out.includes('💳 Payment: QRIS'));
  assert.ok(out.includes('Courier: Anteraja Sameday'));
  assert.ok(out.includes('Tracking no.: TRK1'));
  assert.ok(out.includes('Pesanan selesai'));
});

test('formatOrderDetail: distinct subtotal and every tracking event', () => {
  const text = formatOrderDetail({
    orderId: 'ord-42',
    status: 'Berhasil',
    items: [],
    subtotal: 9000,
    totalPaid: 10000,
    paymentChannel: null,
    timeline: [],
    courier: null,
    trackingNumbers: ['T1'],
    trackingEvents: Array.from({ length: 8 }, (_, i) => ({
      at: '2026-11-03',
      description: `Event ${i}`,
    })),
  });
  assert.ok(text.includes('Subtotal: Rp9.000'));
  assert.ok(text.includes('Event 7'), 'the eighth tracking event is shown, not clipped');
  assert.ok(!text.includes('more tracking events'));
});

test('voucherBenefit: fixed, percentage with cap, and coin cashback', () => {
  assert.equal(voucherBenefit({ discount_value: 1000000000 }, 'IDR'), 'Rp10.000 off');
  assert.equal(
    voucherBenefit({ discount_percentage: 8, discount_cap: 100000000000 }, 'IDR'),
    '8% off (max Rp1.000.000)',
  );
  assert.equal(
    voucherBenefit({ reward_percentage: 10, reward_cap: 2500000 }, 'IDR'),
    '10% coins cashback (max 25 coins)',
  );
});

test('vouchersFromPayload: reads voucher_infos, including code-less applied vouchers', () => {
  const vouchers = vouchersFromPayload({
    data: {
      promotion_info: {
        voucher_infos: [
          {
            voucher_id: '771',
            voucher_code: '',
            calculated_benefit_value: 10000,
            benefit_type: 'discount',
          },
          { voucher_code: 'HEMAT5', discount_value: 500000000 },
          { voucher_code: 'NOPE', calculated_benefit_value: 0 },
        ],
      },
    },
  });
  assert.equal(vouchers.length, 2);
  assert.equal(vouchers[0].discount_value, 10000 * 100000);
  assert.equal(vouchers[1].voucher_code, 'HEMAT5');
});

test('formatNotification: title, time, order link and body', () => {
  const out = formatNotification(
    {
      title: 'Confirm Receipt',
      body: 'Rate your items',
      unix: 1790679600,
      orderId: '243739605230995',
      typeText: 'order',
    },
    2,
  );
  assert.ok(out.startsWith('2. **Confirm Receipt** ('));
  assert.ok(out.includes('order `243739605230995`'));
  assert.ok(out.includes('🔗 https://www.tokopedia.com/order-list'));
  assert.ok(out.endsWith('Rate your items'));
});

test('formatNotification: no order id, no link', () => {
  const out = formatNotification(
    { title: 'Shipped', body: 'On its way', unix: 1790679600, typeText: 'order' },
    1,
  );
  assert.ok(out.includes('**Shipped**'));
  assert.ok(!out.includes('🔗'));
});
