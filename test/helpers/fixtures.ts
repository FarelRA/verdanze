import { readFileSync } from 'node:fs';
import type { PdpItem, PdpModel, PdpResponse } from '../../src/api/types/product.js';
import type { Rating } from '../../src/api/types/reviews.js';
import type { CollectedResponse } from '../../src/browser/capture.js';
import type { CartItem } from '../../src/tools/cart/types.js';
import { lineKey } from '../../src/tools/checkout/ticks.js';

/** Models as the PDP assembly normalises them (prices already x 100000). */
export function fakeModels(): PdpModel[] {
  return [
    {
      model_id: 139145426356,
      name: '200w 25 000mAh',
      price: 26900000,
      price_before_discount: 74750000,
      stock: null,
      has_stock: true,
      extinfo: { tier_index: [0], is_pre_order: false },
    },
    {
      model_id: 139145426358,
      name: '100w 12 000mAh',
      price: 18209000,
      price_before_discount: 42250000,
      stock: null,
      has_stock: false,
      extinfo: { tier_index: [2], is_pre_order: true },
    },
  ];
}

export function fakeRating(overrides: Partial<Rating> = {}): Rating {
  return {
    rating_star: 4,
    comment: 'Bagus\nsekali',
    author_username: 'buyer1',
    anonymous: false,
    ctime: 1771988322,
    like_count: 3,
    images: ['a', 'b'],
    videos: [{}],
    product_items: [{ model_name: 'Red,M' }],
    ...overrides,
  };
}

// Single-SKU listings can carry a placeholder tier whose only option is "".
export const placeholderItem = {
  item_id: 1,
  shop_id: 1,
  title: 't',
  tier_variations: [{ name: '', options: [''] }],
} as unknown as PdpItem;

export const wattages = {
  item_id: 1,
  shop_id: 1,
  title: 't',
  tier_variations: [
    { name: 'Model', options: ['【45W】 3 Ports', '【65W】 3 Ports', '【100W】 4 Ports'] },
  ],
} as unknown as PdpItem;

export const mousePdp = {
  item: {
    item_id: 47060432055,
    shop_id: 78730497,
    title: 'Mouse Wireless',
    currency: 'IDR',
    brand: 'ProtoArc',
    condition: 1,
    item_rating: { rating_star: 4.87, rating_count: [] },
    categories: [{ display_name: 'Komputer' }, { display_name: 'Mouse' }],
    stock: 120,
    shop_location: 'KOTA JAKARTA PUSAT',
  },
  product_price: {
    price: { single_value: 29577200000, range_min: -1, range_max: -1 },
    price_before_discount: { single_value: 48800000000, range_min: -1, range_max: -1 },
    final_price_info: {
      final_price_vouchers: {
        shop_voucher: { voucher_code: 'SVC-1', voucher_discount: 914800000 },
      },
    },
  },
  product_review: { total_rating_count: 1234, sold_count_display: '1,2rb' },
  product_shipping: {
    shipping_fee_info: {
      ship_from_location: 'Jakarta',
      price: { single_value: -1, range_min: 900000000, range_max: 1900000000 },
    },
  },
  shop_detailed: {
    shopid: 78730497,
    name: 'ProtoArc Official',
    rating_star: 4.9,
    is_official_shop: true,
  },
} as unknown as NonNullable<PdpResponse['data']>;

export const loggedIn = async () => true;

export const loggedOut = async () => false;

export const cartLine = (o: Partial<CartItem>): CartItem => ({
  itemid: '1',
  shopid: '10',
  modelid: '100',
  name: 'Item',
  price: 100000,
  quantity: 1,
  checkout: false,
  ...o,
});

// Personal values planted in checkout fixtures: none of these may ever appear
// in a preview result or its text.
export const PERSONAL = [
  'Budi Santoso',
  '6281299990000',
  'Kenanga',
  'Kebayoran',
  '12160',
  'budi.santoso@example.com',
  '987654321',
  'Transfer Bank',
];

export const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as T;

/** A collected update_cart_v2 response naming one cart line at one quantity. */
export const cartUpdate = (
  cartId: number,
  quantity: number,
  ok = true,
): CollectedResponse => ({
  url: 'https://gql.tokopedia.com/graphql/update_cart_v2',
  postData: JSON.stringify([
    { variables: { carts: [{ cart_id: String(cartId), quantity, product_id: '100' }] } },
  ]),
  json: [
    {
      data: {
        update_cart_v2: {
          status: ok ? 'OK' : 'ERROR',
          data: { status: ok, error: '' },
        },
      },
    },
  ],
});

/** A collected set_cartlist_checkbox_state response ticking one line. */
export const tickUpdate = (cartId: number, ticked: boolean): CollectedResponse => ({
  url: 'https://gql.tokopedia.com/graphql/set_cartlist_checkbox_state',
  postData: JSON.stringify([
    { variables: { params: [{ cart_id: cartId, checkbox_state: ticked }] } },
  ]),
  json: [{ data: { set_cartlist_checkbox_state: { status: 'OK' } } }],
});

/** A cart whose ticks `restoreTicks` reads and clicks; `sticks` is whether a click holds. */
export function fakeTickedCart(lines: CartItem[], sticks: boolean) {
  const stats = { reads: 0, clicks: 0 };
  const read = async (): Promise<CartItem[]> => {
    stats.reads++;
    return lines.map((l) => ({ ...l }));
  };
  const toggle = async (line: CartItem): Promise<boolean> => {
    stats.clicks++;
    const real = lines.find((l) => lineKey(l) === lineKey(line));
    if (real && sticks) real.checkout = !real.checkout;
    return true;
  };
  return { stats, read, toggle };
}
