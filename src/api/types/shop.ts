/** A shop profile assembled from Tokopedia shop data, in the shape the formatters expect. */
export interface ShopBase {
  shopid: string;
  name: string;
  description?: string | null;
  account?: { username?: string } | null;
  rating_star?: number;
  follower_count?: number;
  item_count?: number;
  response_rate?: number;
  /** Seconds. */
  response_time?: number;
  /** Unix seconds. */
  ctime?: number;
  last_active_time?: number;
  vacation?: boolean;
  is_official_shop?: boolean;
  is_verified?: boolean;
  is_preferred_plus_seller?: boolean;
}

export interface ShopBaseResponse {
  error?: number;
  error_msg?: string;
  data?: ShopBase;
}

/** A shop as listed inside Tokopedia search results, assembled for formatting. */
export interface SearchUser {
  shopid: string;
  username?: string | null;
  shopname?: string | null;
  follower_count?: number | null;
  products?: number | null;
  shop_rating?: number | null;
  response_rate?: number | null;
  /** Seconds. */
  response_time?: number | null;
  is_official_shop?: boolean | null;
  /** Power Merchant seller. */
  ps_plus?: boolean | null;
  /** A few of the shop's listings; the only place a location appears. */
  items?: Array<{ item_basic?: { shop_location?: string | null } | null }> | null;
}

export interface SearchUserResponse {
  error?: number;
  error_msg?: string;
  data?: { users?: SearchUser[] | null; total_count?: number | null } | null;
}
