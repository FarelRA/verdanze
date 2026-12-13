/** One product, normalised from a Tokopedia search result, so the formatting code does not have to care about the raw payload. */
export interface SearchResult {
  itemid: number;
  shopid: string;
  /** Canonical product URL when the payload carries one (Tokopedia PDPs have no numeric route). */
  url?: string;
  name: string;
  /** All prices are the real amount x 100000, the scale every formater expects. */
  price: number;
  priceMin?: number;
  priceMax?: number;
  priceBeforeDiscount?: number;
  /** What it costs with a shop voucher applied, when Tokopedia advertises one. */
  priceWithVoucher?: number;
  currency?: string;
  ratingStar?: number;
  discountPercent?: number;
  sold?: number;
  soldText?: string;
  shopLocation?: string;
  isOfficialShop?: boolean;
}

/** The shop voucher folded into a displayed price, when Tokopedia reports one. */
export interface ShopVoucherHint {
  voucher_code?: string | null;
  /** Amount taken off, x 100000 like prices. */
  voucher_discount?: number | null;
}

/** Raw product object inside a Tokopedia search response. */
export interface TokopediaSearchProduct {
  id: string;
  name: string;
  url: string;
  mediaURL?: { image?: string; image300?: string } | null;
  shop?: {
    id?: string;
    name?: string;
    url?: string;
    city?: string;
    tier?: number;
  } | null;
  price?: {
    text?: string;
    number?: number;
    range?: string;
    original?: string;
    discountPercentage?: number;
  } | null;
  freeShipping?: { url?: string } | null;
  rating?: string | null;
  stock?: number | null;
  parent_id?: string | number | null;
  parent_id_str?: string | null;
  meta?: { parentID_str_auto_?: string | null; parentID?: string | number | null } | null;
  category?: { id?: string; name?: string } | null;
}

/** `searchProductV5` payload after GraphQL batch unwrapping. */
export interface TokopediaSearchPayload {
  data?: {
    searchProductV5?: {
      header?: { totalData?: number; keywordProcess?: string; additionalParams?: string };
      data?: {
        totalDataText?: string;
        products?: TokopediaSearchProduct[] | null;
      };
    };
  };
}

/** One filter group inside a `filter_sort_product` payload. */
export interface TokopediaFilterGroup {
  title?: string;
  template_name?: string;
  options?: Array<{
    name?: string;
    key?: string;
    value?: string;
    totalData?: number | string;
    isPopular?: boolean;
    isNew?: boolean;
    child?: Array<{ name?: string; key?: string; value?: string }> | null;
  } | null> | null;
}

/** `filter_sort_product` payload after GraphQL batch unwrapping. */
export interface TokopediaFilterSortPayload {
  data?: {
    filter_sort_product?: {
      data?: {
        filter?: TokopediaFilterGroup[] | null;
        sort?: Array<{ name?: string; value?: string | number }> | null;
      };
    };
  };
}
