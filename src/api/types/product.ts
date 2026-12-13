import type { ShopVoucherHint } from './search.js';

interface PdpCategory {
  display_name: string;
}

export interface PdpModel {
  model_id: number;
  name: string;
  /** Real amount × 100000, as everywhere else. */
  price: number;
  price_before_discount?: number | null;
  /**
   * Exact counts are null in the PC PDP payload (detail_level 0). Tokopedia only
   * returns them from cart_panel/select_variation_pc, one variant at a time.
   */
  stock?: number | null;
  normal_stock?: number | null;
  /** Whether the variant can be bought at all; the only stock signal get_pc gives. */
  has_stock?: boolean | null;
  status?: number | null;
  extinfo?: {
    tier_index?: number[];
    is_pre_order?: boolean;
  } | null;
}

/** One axis of variation, e.g. "Colour" with options ["Red", "Blue"]. */
export interface PdpTierVariation {
  name: string;
  options: string[];
}

/** Response to selecting a variant, the only place exact stock appears. */
export interface SelectVariationResponse {
  error?: number;
  error_msg?: string;
  data?: { stock?: number | null };
}

export interface PdpItem {
  item_id: number;
  shop_id: string;
  title: string;
  models?: PdpModel[] | null;
  tier_variations?: PdpTierVariation[] | null;
  brand?: string;
  /** 1 = new, otherwise used. */
  condition?: number;
  currency?: string;
  item_rating?: { rating_star: number; rating_count: number[] };
  shop_location?: string;
  categories?: PdpCategory[];
  description?: string;
  stock?: number | null;
  normal_stock?: number | null;
  historical_sold?: number;
  is_free_shipping?: boolean;
  is_official_shop?: boolean;
}

/** A price value: prices are the real amount × 100000. range_* are -1 when single. */
export interface PdpPriceValue {
  single_value: number;
  range_min: number;
  range_max: number;
}

export interface PdpProductPrice {
  discount?: number;
  /** The headline price, which already has the voucher in `final_price_info` taken off. */
  price: PdpPriceValue;
  price_before_discount?: PdpPriceValue;
  final_price_info?: {
    final_price_vouchers?: { shop_voucher?: ShopVoucherHint | null } | null;
  } | null;
}

/** /api/v4/pdp/get_pc → data.product_review, where the sold/review counts live. */
interface PdpProductReview {
  total_rating_count?: number;
  cmt_count?: number;
  /** Human-formatted sold counts, e.g. "355", "1,2rb". */
  sold_count_display?: string;
  historical_sold_display?: string;
  global_sold_display?: string;
  liked?: boolean;
}

export interface PdpResponse {
  error?: number;
  error_msg?: string;
  data?: {
    item: PdpItem;
    product_price: PdpProductPrice;
    product_review?: PdpProductReview;
    product_attributes?: { attrs?: PdpAttribute[] | null } | null;
    product_shipping?: PdpShipping | null;
    shop_detailed?: PdpShop | null;
  };
}

/** get_pc → data.product_attributes: the listing's spec sheet. */
export interface PdpAttribute {
  name: string;
  value: string;
  /** Null on Tokopedia's synthetic rows (e.g. "Discount stock"), set on real specs. */
  id?: number | null;
}

interface PdpChannel {
  name: string;
  price?: PdpPriceValue;
  channel_delivery_info?: { edt_text?: string | null } | null;
}

/** get_pc → data.product_shipping. */
export interface PdpShipping {
  free_shipping?: { min_spend?: PdpPriceValue | null; has_fss?: boolean } | null;
  shipping_fee_info?: { ship_from_location?: string; price?: PdpPriceValue } | null;
  ungrouped_channel_infos?: PdpChannel[] | null;
}

/** get_pc → data.shop_detailed: the seller, bundled with the listing. */
export interface PdpShop {
  shopid: string;
  name: string;
  rating_star?: number;
  response_rate?: number;
  follower_count?: number;
  item_count?: number;
  is_official_shop?: boolean;
  is_verified?: boolean;
  is_preferred_plus_seller?: boolean;
  vacation?: boolean;
}

