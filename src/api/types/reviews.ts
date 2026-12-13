export interface Rating {
  rating_star: number;
  comment?: string | null;
  author_username?: string | null;
  anonymous?: boolean;
  /** Unix seconds. */
  ctime: number;
  like_count?: number | null;
  images?: string[] | null;
  videos?: unknown[] | null;
  product_items?: Array<{ model_name?: string | null }> | null;
  ItemRatingReply?: { comment?: string | null } | null;
}

export interface RatingSummary {
  rating_total: number;
  /** Counts for 1★..5★, in that order. */
  rating_count: number[];
  rcount_with_context?: number;
  rcount_with_media?: number;
}

export interface RatingsResponse {
  error?: number;
  error_msg?: string;
  data?: {
    ratings?: Rating[] | null;
    item_rating_summary?: RatingSummary | null;
    has_more?: boolean;
  };
}


/** Raw review object inside a Tokopedia `productReviewList` payload. */
export interface TokopediaReview {
  id?: string;
  variantName?: string | null;
  message?: string | null;
  productRating?: number;
  reviewCreateTime?: string | number;
  isAnonymous?: boolean;
  imageAttachments?: Array<{ imageUrl?: string }> | null;
  videoAttachments?: Array<{ videoUrl?: string }> | null;
  reviewResponse?: { message?: string | null } | null;
  user?: { fullName?: string | null } | null;
  likeDislike?: { totalLike?: number } | null;
}

/** `productReviewList` payload after GraphQL batch unwrapping. */
export interface TokopediaReviewListPayload {
  data?: {
    productrevGetProductReviewList?: {
      list?: TokopediaReview[] | null;
      totalReviews?: number;
      hasNext?: boolean;
      shop?: { name?: string } | null;
    } | null;
  };
}

/** Rating summary payload from the PDP `productRatingAndTopics` operation. */
export interface TokopediaRatingSummaryPayload {
  data?: {
    productrevGetProductRatingAndTopics?: {
      rating?: {
        ratingScore?: string;
        totalRating?: number;
        totalRatingWithImage?: number;
        positivePercentageFmt?: string;
        detail?: Array<{ rate?: number; totalReviews?: number; percentageFloat?: number }> | null;
      } | null;
    } | null;
  };
}
