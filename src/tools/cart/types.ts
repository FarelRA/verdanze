/** One normalized cart line, in the shape the formatters expect. */
export interface CartItem {
  itemid: string;
  shopid: string;
  modelid?: string;
  /** Tokopedia cart line ID, the identity checkbox/update calls confirm against. */
  cartId?: number;
  name: string;
  model_name?: string | null;
  /** Raw IDR amount x 100000. */
  price: number;
  price_before_discount?: number | null;
  quantity: number;
  item_stock?: number | null;
  currency?: string;
  /** Whether the line’s checkbox is ticked, i.e. it would go to checkout. */
  checkout?: boolean;
  /** Canonical product URL when the payload carries one. */
  url?: string;
}

export interface CartBlock {
  shops?: Array<{ shopname?: string; shopid: string }> | null;
  items?: CartItem[] | null;
}

/** Raw shop group inside a `cart_revamp_v4` payload. */
export interface TokopediaCartGroup {
  cart_string?: string;
  group_information?: { name?: string } | null;
  group_shop_v2_cart?: Array<Record<string, any>> | null;
  checkbox_state?: boolean | number | string | null;
  total_cart_price?: number | null;
}

/** `cart_revamp_v4` payload after GraphQL batch unwrapping. */
export interface TokopediaCartPayload {
  data?: {
    cart_revamp_v4?: {
      data?: {
        available_section?: { available_group?: TokopediaCartGroup[] | null } | null;
        unavailable_section?: TokopediaCartGroup[] | null;
      } | null;
    } | null;
  };
}
