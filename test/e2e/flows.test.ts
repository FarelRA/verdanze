import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeEnv, McpClient, PDP_URL } from './harness.js';

test('tool flows over a fake browser, through the daemon', { timeout: 180000 }, async () => {
  const client = new McpClient(fakeEnv());
  try {
    await client.init();
    const list = await client.call('tools/list', {});
    const tools = list.result.tools as Array<{ name: string; outputSchema?: unknown }>;
    assert.equal(tools.length, 27);
    assert.equal(tools.filter((t) => t.outputSchema).length, 27);

    const search = await client.toolsCall('search_products', { query: 'mouse' });
    assert.equal(search.isError, undefined, JSON.stringify(search));
    assert.equal(search.structuredContent.results[0].itemId, '111');
    assert.equal(search.structuredContent.results[0].discountPercent, 38);
    assert.equal(search.structuredContent.results[0].officialShop, true);
    assert.ok(search.content[0].text.includes('shop 222 · item 111'));

    const detail = await client.toolsCall('get_product_detail', { url: PDP_URL });
    assert.equal(detail.isError, undefined, JSON.stringify(detail));
    assert.equal(detail.structuredContent.title, 'Mouse Wireless');
    assert.equal(detail.structuredContent.location, 'Jakarta');
    assert.ok(!detail.content[0].text.includes('truncated here'));
    assert.ok(detail.structuredContent.description.length > 400, 'full description in structured output');

    const variants = await client.toolsCall('get_product_variants', { url: PDP_URL });
    assert.equal(variants.isError, undefined, JSON.stringify(variants));
    assert.equal(variants.structuredContent.variants[0].modelId, '111');
    assert.equal(variants.structuredContent.variants.length, 3);
    assert.equal(variants.structuredContent.variants[1].inStock, false);
    assert.ok(variants.content[0].text.includes('to Rp400.000'));

    const reviews = await client.toolsCall('get_product_reviews', { url: PDP_URL });
    assert.equal(reviews.isError, undefined, JSON.stringify(reviews));
    assert.equal(reviews.structuredContent.product.title, 'Mouse Wireless');
    assert.deepEqual(reviews.structuredContent.reviews[0].images, ['https://img/1.jpg']);
    assert.ok(reviews.structuredContent.summary.byStar[0].percent > 0);

    const categories = await client.toolsCall('get_categories', {});
    assert.equal(categories.isError, undefined, JSON.stringify(categories));
    assert.equal(categories.structuredContent.categories[0].id, '11044258');
    const browse = await client.toolsCall('browse_category', { categoryId: '11044364', limit: 1 });
    assert.equal(browse.isError, undefined, JSON.stringify(browse));
    assert.equal(browse.structuredContent.results[0].itemId, '112');

    const recs = await client.toolsCall('get_recommendations', { shopId: '222', itemId: '111', limit: 1 });
    assert.equal(recs.isError, undefined, JSON.stringify(recs));
    assert.equal(recs.structuredContent.results[0].itemId, '999');

    const shopInfo = await client.toolsCall('get_shop_info', { shopId: '222' });
    assert.equal(shopInfo.isError, undefined, JSON.stringify(shopInfo));
    assert.deepEqual(shopInfo.structuredContent.badges, ['Official Store']);
    const shopSearch = await client.toolsCall('search_shops', { query: 'logi' });
    assert.equal(shopSearch.isError, undefined, JSON.stringify(shopSearch));
    assert.equal(shopSearch.structuredContent.shops[0].shopId, '222');
    const shopProducts = await client.toolsCall('get_shop_products', { shopId: '222' });
    assert.equal(shopProducts.isError, undefined, JSON.stringify(shopProducts));
    assert.equal(shopProducts.structuredContent.results[0].itemId, '111');

    const flash = await client.toolsCall('get_flash_sale', { limit: 1 });
    assert.equal(flash.isError, undefined, JSON.stringify(flash));
    assert.equal(flash.structuredContent.deals[0].claimed, 95);

    const cart = await client.toolsCall('get_cart', {});
    assert.equal(cart.isError, undefined, JSON.stringify(cart));
    assert.equal(cart.structuredContent.shops[0].items[0].ticked, true);
    assert.equal(cart.structuredContent.subtotal, 100000);

    const liked = await client.toolsCall('like_product', { url: PDP_URL, like: true });
    assert.equal(liked.isError, undefined, JSON.stringify(liked));
    assert.equal(liked.structuredContent.changed, true);
    assert.equal(liked.structuredContent.liked, true);
    const followed = await client.toolsCall('follow_shop', { shopId: '222', follow: true });
    assert.equal(followed.isError, undefined, JSON.stringify(followed));
    assert.equal(followed.structuredContent.changed, true);
    const claimed = await client.toolsCall('claim_shop_voucher', { shopId: '222', voucherCode: 'SVC1' });
    assert.equal(claimed.isError, undefined, JSON.stringify(claimed));
    assert.equal(claimed.structuredContent.status, 'claimed');
    const added = await client.toolsCall('add_to_cart', {
      url: PDP_URL,
      modelId: '111',
      quantity: 2,
    });
    assert.equal(added.isError, undefined, JSON.stringify(added));
    assert.equal(added.structuredContent.recordedModelId, '111');
    assert.equal(added.structuredContent.lineTotal, 609840);

    const soldOut = await client.toolsCall('add_to_cart', {
      url: PDP_URL,
      modelId: '112',
      quantity: 1,
    });
    assert.equal(soldOut.isError, undefined, JSON.stringify(soldOut));
    assert.equal(soldOut.structuredContent.quantity, 0, 'nothing was added');
    assert.ok(soldOut.content[0].text.includes('out of stock'));
    assert.ok(soldOut.content[0].text.includes('Black'), 'in-stock alternatives are listed');

    const grey = await client.toolsCall('add_to_cart', {
      url: PDP_URL,
      modelId: '113',
      quantity: 1,
    });
    assert.equal(grey.isError, undefined, JSON.stringify(grey));
    assert.equal(grey.structuredContent.variant, 'Grey');
    assert.equal(grey.structuredContent.lineTotal, 350000);

    const unliked = await client.toolsCall('like_product', { url: PDP_URL, like: false });
    assert.equal(unliked.isError, undefined, JSON.stringify(unliked));
    assert.equal(unliked.structuredContent.changed, true);
    assert.equal(unliked.structuredContent.liked, false);
    const unfollowed = await client.toolsCall('follow_shop', { shopId: '222', follow: false });
    assert.equal(unfollowed.isError, undefined, JSON.stringify(unfollowed));
    assert.equal(unfollowed.structuredContent.changed, true);

    const stock = await client.toolsCall('get_product_variants', {
      url: PDP_URL,
      includeStock: true,
      match: 'Black',
    });
    assert.equal(stock.isError, undefined, JSON.stringify(stock));
    assert.equal(stock.structuredContent.variants[0].stock, 10);
    const stockMiss = await client.toolsCall('get_product_variants', {
      url: PDP_URL,
      includeStock: true,
      match: 'Nope',
    });
    assert.equal(stockMiss.structuredContent.variants[0].stock, null);
    assert.ok(stockMiss.content[0].text.includes('No variant name contains "Nope"'));

    const cartUp = await client.toolsCall('update_cart_item', { itemId: '111', modelId: '111', quantity: 3 });
    assert.equal(cartUp.isError, undefined, JSON.stringify(cartUp));
    assert.equal(cartUp.structuredContent.appliedQuantity, 3);
    assert.equal(cartUp.structuredContent.changed, true);
    const cartSame = await client.toolsCall('update_cart_item', { itemId: '111', modelId: '111', quantity: 3 });
    assert.equal(cartSame.structuredContent.changed, false);
    const cartFar = await client.toolsCall('update_cart_item', { itemId: '111', modelId: '111', quantity: 25 });
    assert.equal(cartFar.isError, undefined, JSON.stringify(cartFar));
    assert.equal(cartFar.structuredContent.appliedQuantity, 25, 'quantity changes are uncapped');

    const shopVouchers = await client.toolsCall('get_shop_vouchers', { shopId: '222' });
    assert.equal(shopVouchers.isError, undefined, JSON.stringify(shopVouchers));
    assert.equal(shopVouchers.structuredContent.vouchers.length, 3);
    assert.equal(shopVouchers.structuredContent.vouchers[1].claimed, true);
    const claimedAgain = await client.toolsCall('claim_shop_voucher', { shopId: '222', voucherCode: 'SVC2' });
    assert.equal(claimedAgain.structuredContent.status, 'already_claimed');
    const notClaimable = await client.toolsCall('claim_shop_voucher', { shopId: '222', voucherCode: 'SVC3' });
    assert.equal(notClaimable.structuredContent.status, 'not_claimable');
    const unknownCode = await client.toolsCall('claim_shop_voucher', { shopId: '222', voucherCode: 'NOPE1' });
    assert.equal(unknownCode.isError, undefined, JSON.stringify(unknownCode));
    assert.equal(unknownCode.structuredContent.status, 'not_found');
    assert.ok(unknownCode.content[0].text.includes('SVC1'), 'available codes are listed');

    const preview = await client.toolsCall('preview_checkout', {
      items: [{ shopId: '222', itemId: '111', modelId: '111' }],
    });
    assert.equal(preview.isError, undefined, JSON.stringify(preview));
    assert.equal(preview.structuredContent.restored, true);
    assert.equal(preview.structuredContent.totalPayable, 109000 * 100000);
    assert.equal(preview.structuredContent.shops[0].shippingFee, 9000 * 100000);
    assert.ok(preview.content[0].text.includes('Total payable'));

    const cartDel = await client.toolsCall('update_cart_item', { itemId: '111', modelId: '111', quantity: 0 });
    assert.equal(cartDel.isError, undefined, JSON.stringify(cartDel));
    assert.equal(cartDel.structuredContent.removed, true);

    const orders = await client.toolsCall('get_orders', { limit: 1 });
    assert.equal(orders.isError, undefined, JSON.stringify(orders));
    assert.equal(orders.structuredContent.orders[0].orderId, '999');
    const orderDetail = await client.toolsCall('get_order_detail', { orderId: '999' });
    assert.equal(orderDetail.isError, undefined, JSON.stringify(orderDetail));
    assert.equal(orderDetail.structuredContent.totalPaid, 304920);
    assert.equal(orderDetail.structuredContent.subtotal, 300000);

    const vouchers = await client.toolsCall('get_my_vouchers', {});
    assert.equal(vouchers.isError, undefined, JSON.stringify(vouchers));
    assert.equal(vouchers.structuredContent.vouchers[0].code, 'SVC1');
    const coins = await client.toolsCall('get_coins', {});
    assert.equal(coins.isError, undefined, JSON.stringify(coins));
    assert.equal(coins.structuredContent.balance, 5000);
    const notifs = await client.toolsCall('get_notifications', { category: 'order' });
    assert.equal(notifs.isError, undefined, JSON.stringify(notifs));
    assert.equal(notifs.structuredContent.notifications[0].orderId, '999');
    assert.ok(notifs.structuredContent.notifications[0].orderUrl.includes('/order-list'));

    const suggest = await client.toolsCall('get_search_suggestions', { query: 'mouse' });
    assert.equal(suggest.isError, undefined, JSON.stringify(suggest));
    assert.deepEqual(suggest.structuredContent.suggestions, ['mouse wireless']);
    const trending = await client.toolsCall('get_search_suggestions', {});
    assert.equal(trending.isError, undefined, JSON.stringify(trending));
    assert.deepEqual(trending.structuredContent.suggestions, ['mouse']);

    const status = await client.toolsCall('check_login_status', {});
    assert.deepEqual(status.structuredContent, { loggedIn: true, domain: 'www.tokopedia.com' });
  } finally {
    await client.close();
  }
});

test('preview_checkout ticks an unticked line and restores it', { timeout: 180000 }, async () => {
  const unticked = [
    {
      itemid: '111',
      shopid: '222',
      shopName: 'Logi',
      shopDomain: 'logi',
      modelid: '111',
      name: 'Mouse',
      variant: 'Black',
      price: 50000,
      before: 80000,
      qty: 2,
      ticked: false,
      cartId: 555,
    },
  ];
  const client = new McpClient(fakeEnv({ FAKE_CART_JSON: JSON.stringify(unticked) }));
  try {
    await client.init();
    const preview = await client.toolsCall('preview_checkout', {
      items: [{ shopId: '222', itemId: '111', modelId: '111' }],
    });
    assert.equal(preview.isError, undefined, JSON.stringify(preview));
    assert.equal(preview.structuredContent.restored, true);
    assert.equal(preview.structuredContent.totalPayable, 109000 * 100000);
  } finally {
    await client.close();
  }
});
