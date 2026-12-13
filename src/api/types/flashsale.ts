export interface FlashSaleSession {
  name?: string;
  /** Unix seconds. */
  start_time: number;
  end_time: number;
  is_ongoing?: boolean;
}

export interface FlashSaleItem {
  itemid: number;
  shopid: string;
  name: string;
  url?: string;
  price: number;
  price_before_discount?: number;
  discount?: string | null;
  /** Units still available at the flash price. */
  stock?: number;
  /** Units allocated to the flash sale in total. */
  flash_sale_stock?: number;
  item_rating?: { rating_star?: number } | null;
}

