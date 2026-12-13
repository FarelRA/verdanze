import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import type { CollectedResponse } from '../../src/browser/capture.js';
import type { CartItem } from '../../src/tools/cart/types.js';
import { selectionUpdates } from '../../src/tools/cart/rows.js';
import {
  assertOffCheckout,
  lineKey,
  restoreSelection,
  restoreTicks,
} from '../../src/tools/checkout/ticks.js';
import { clearFakeCart, fakeCartRow, inFakeCart } from '../helpers/fake-dom.js';
import { cartLine, fakeTickedCart, tickUpdate } from '../helpers/fixtures.js';

test('lineKey: model id falls back to 0 when absent', () => {
  assert.equal(lineKey(cartLine({ shopid: '222', itemid: '111', modelid: '1' })), '222/111/1');
  const noModel = cartLine({ shopid: '222', itemid: '111' });
  delete (noModel as { modelid?: string }).modelid;
  assert.equal(lineKey(noModel), '222/111/0');
});

test('assertOffCheckout: refuses clicks on the checkout page', () => {
  assert.throws(
    () =>
      assertOffCheckout({ url: () => 'https://www.tokopedia.com/cart/checkout?t_id=1' } as unknown as Page),
    /Refusing to click/,
  );
  assert.doesNotThrow(() =>
    assertOffCheckout({ url: () => 'https://www.tokopedia.com/cart' } as unknown as Page),
  );
});

test('selectionUpdates: counts only accepted tick calls landing in the wanted state', () => {
  const got = [
    tickUpdate(555, true),
    tickUpdate(555, false),
    tickUpdate(556, true),
    {
      url: 'https://gql.tokopedia.com/graphql/set_cartlist_checkbox_state',
      postData: 'not json',
      json: {},
    },
  ];
  assert.equal(selectionUpdates(got, 555, true), 1);
  assert.equal(selectionUpdates(got, 555, false), 1);
  assert.equal(selectionUpdates(got, undefined, true), 0);
});

test('restoreTicks: clicks the lines that differ, then reads the cart again to confirm', async () => {
  const a = cartLine({ itemid: '1', checkout: false });
  const b = cartLine({ itemid: '2', checkout: true });
  const cart = fakeTickedCart([a, b], true);
  assert.equal(await restoreTicks(cart.read, cart.toggle, new Set([lineKey(a)])), true);
  assert.deepEqual(cart.stats, { reads: 2, clicks: 2 });
  assert.deepEqual([a.checkout, b.checkout], [true, false]);

  const untouched = fakeTickedCart([a, b], true);
  assert.equal(await restoreTicks(untouched.read, untouched.toggle, new Set([lineKey(a)])), true);
  assert.deepEqual(untouched.stats, { reads: 1, clicks: 0 });
});

test('restoreTicks: a click Tokopedia acknowledged but that did not hold is not a restore', async () => {
  const a = cartLine({ itemid: '1', checkout: true });
  const cart = fakeTickedCart([a], false);
  assert.equal(await restoreTicks(cart.read, cart.toggle, new Set()), false);
  assert.equal(await restoreTicks(async () => undefined, cart.toggle, new Set()), false);
});

test('restoreTicks: gives up when reads never agree or toggles keep failing', async () => {
  const line = cartLine({ shopid: '222', itemid: '111', modelid: '1', checkout: false });
  assert.equal(
    await restoreTicks(
      async () => undefined,
      async () => true,
      new Set<string>(),
    ),
    false,
  );
  let toggles = 0;
  assert.equal(
    await restoreTicks(
      async () => [line],
      async () => {
        toggles += 1;
        return false;
      },
      new Set([lineKey(line)]),
    ),
    false,
  );
  assert.equal(toggles, 2);
});

/** Tokopedia cart_revamp_v4 payload carrying the given lines. */
function cartPayloadJson(lines: CartItem[]) {
  return [
    {
      data: {
        cart_revamp_v4: {
          data: {
            available_section: {
              available_group: [
                {
                  group_shop_v2_cart: [
                    {
                      shop: { shop_id: '222', shop_name: 'Toko' },
                      cart_details: [
                        {
                          products: lines.map((l) => ({
                            parent_id: l.itemid,
                            product_id: l.modelid ?? l.itemid,
                            cart_id: l.cartId ?? 555,
                            product_name: l.name,
                            product_price: l.price / 100000,
                            product_quantity: l.quantity,
                            checkbox_state: Boolean(l.checkout),
                          })),
                        },
                      ],
                    },
                  ],
                },
              ],
            },
            unavailable_section: [],
          },
        },
      },
    },
  ];
}

function fakeCartPage(got: CollectedResponse[], carts: CartItem[][]): Page {
  let gotoCount = 0;
  const row = fakeCartRow('Item', { ticked: false });
  const base = inFakeCart([row.row]);
  const page = {
    url: () => 'https://www.tokopedia.com/cart',
    goto: async () => {
      const lines = carts[Math.min(gotoCount++, carts.length - 1)];
      got.push({
        url: 'https://gql.tokopedia.com/graphql/cart_revamp_v4',
        postData: '',
        json: cartPayloadJson(lines),
      });
    },
    evaluate: async (fn: (arg: unknown) => unknown, arg: unknown) => {
      // Clicking the checkbox is Tokopedia accepting the tick.
      const before = row.box.clicks;
      const result = fn(arg);
      if (row.box.clicks > before) got.push(tickUpdate(555, row.box.checked));
      return result;
    },
    waitForTimeout: async () => {},
  } as unknown as Page;
  void base;
  return page;
}

test('restoreSelection: puts ticks back through the cart page checkbox', async () => {
  const unticked = cartLine({ shopid: '222', itemid: '111', modelid: '1', checkout: false, cartId: 555 });
  const tickedLine = { ...unticked, checkout: true };
  const wanted = new Set([lineKey(unticked)]);

  const gotOk: CollectedResponse[] = [];
  assert.equal(await restoreSelection(fakeCartPage(gotOk, [[unticked], [tickedLine]]), gotOk, wanted), '');

  const gotSame: CollectedResponse[] = [];
  assert.equal(await restoreSelection(fakeCartPage(gotSame, [[tickedLine]]), gotSame, wanted), '');

  const gotStuck: CollectedResponse[] = [];
  const note = await restoreSelection(
    fakeCartPage(gotStuck, [[unticked], [unticked], [unticked]]),
    gotStuck,
    wanted,
  );
  assert.ok(note.includes('Could not confirm'));
  clearFakeCart();
});
