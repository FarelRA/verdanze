import { collectedJson, gqlEntry, verdanzeCaptureAll } from './client.js';
import type { Page } from 'playwright-core';
import type { CollectedResponse } from '../browser/capture.js';
import { loadPageCache } from './pageCache.js';
import { findBasicInfo, pageMeta } from './productPage.js';
import { extractVariants } from './variantExtractor.js';
import type { TokopediaRatingSummaryPayload } from './types/reviews.js';
import type { PdpItem, PdpModel, PdpResponse, PdpShipping, PdpTierVariation } from './types/product.js';
import { resolveRef } from './apolloCache.js';
import { rememberShopDomain } from '../tools/shared.js';
import { extractBreadcrumb, extractDescription, extractSpecs } from './productPage.js';

/** Everything one PDP load provides across the product tools. */
export interface PdpBlocks {
  cacheObj: Record<string, unknown>;
  meta: Record<string, string | undefined>;
  rating: TokopediaRatingSummaryPayload | undefined;
  secondary: Record<string, any> | undefined;
  wishlisted: boolean | undefined;
}

const PDP_OPS = ['productRatingAndTopics', 'PDPSecondaryInfo', 'ProductWishlistQuery'];

/**
 * Load a PDP once and gather every block the product tools read: the
 * embedded page cache, meta tags, rating summary, secondary info
 * (seller and shipping), and wishlist state.
 */
export async function collectPdpBlocks(
  page: Page,
  got: CollectedResponse[],
): Promise<PdpBlocks> {
  const [cacheObj, meta, ratingRaw, secondaryRaw, wishlistRaw] = await Promise.all([
    loadPageCache(page),
    pageMeta(page),
    collectedJson<unknown>(got, 'productRatingAndTopics', { timeoutMs: 20000 }).catch(() => undefined),
    collectedJson<unknown>(got, 'PDPSecondaryInfo', { timeoutMs: 20000 }).catch(() => undefined),
    collectedJson<unknown>(got, 'ProductWishlistQuery', { timeoutMs: 20000 }).catch(() => undefined),
  ]);
  try {
    const bi = findBasicInfo(cacheObj ?? {});
    const seg = new URL(page.url()).pathname.split('/').filter(Boolean)[0];
    if (bi && seg) rememberShopDomain(num((bi.data as Record<string, unknown>).shopID), seg);
  } catch {}
  return {
    cacheObj: cacheObj ?? {},
    meta,
    rating: ratingRaw ? gqlEntry<TokopediaRatingSummaryPayload>(ratingRaw) : undefined,
    secondary: secondaryRaw ? gqlEntry<Record<string, any>>(secondaryRaw) : undefined,
    wishlisted:
      typeof gqlEntry<any>(wishlistRaw ?? {})?.data?.ProductWishlistQuery === 'boolean'
        ? (gqlEntry<any>(wishlistRaw).data.ProductWishlistQuery as boolean)
        : undefined,
  };
}

/**
 * Load a PDP once and gather every block the product tools read: the
 * embedded page cache, meta tags, rating summary, secondary info
 * (seller and shipping), and wishlist state.
 */
export async function loadPdpBlocks(pageUrl: string): Promise<PdpBlocks> {
  return verdanzeCaptureAll(pageUrl, {
    apiMatches: PDP_OPS,
    interact: async (page, got) => collectPdpBlocks(page, got),
  });
}

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Parse a formatted IDR amount like "Rp46.600" into raw IDR, or undefined. */
export function parseIdr(text: string | null | undefined): number | undefined {
  if (!text) return undefined;
  const digits = text.replace(/[^0-9]/g, '');
  if (!digits) return undefined;
  const n = Number(digits);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Variant models and tiers assembled from the page cache extract. */
export function pdpVariants(cacheObj: Record<string, unknown>, productId: string) {
  const summary = extractVariants(cacheObj, productId);
  const tiers: PdpTierVariation[] = summary.axes.map((a) => ({
    name: a.name,
    options: a.options.map((o) => o.value),
  }));
  const models: PdpModel[] = summary.skus.map((sku) => {
    const stockN = sku.stock !== null && sku.stock !== '' ? Number(sku.stock) : undefined;
    return {
      model_id: num(sku.productId),
      name: sku.optionNames.join(','),
      price: sku.price * 100000,
      price_before_discount: parseIdr(sku.slashPriceFmt) !== undefined ? parseIdr(sku.slashPriceFmt)! * 100000 : undefined,
      stock: stockN !== undefined && Number.isFinite(stockN) ? stockN : null,
      normal_stock: stockN !== undefined && Number.isFinite(stockN) ? stockN : null,
      has_stock: sku.isBuyable && (stockN === undefined || stockN > 0),
      extinfo: {
        tier_index: sku.optionIds.map((oid) => {
          const idx = summary.axes.findIndex((a) => a.options.some((o) => o.optionId === oid));
          const axis = summary.axes[idx];
          return axis ? axis.options.findIndex((o) => o.optionId === oid) : 0;
        }),
        is_pre_order: false,
      },
    };
  });
  return { summary, tiers, models };
}

/**
 * Assemble the shared PDP response shape the formatters expect from one
 * loaded product page. Field sources are the embedded page cache, meta
 * tags, rating operation, and secondary info operation.
 */
export function assemblePdp(blocks: PdpBlocks): PdpResponse {
  const { cacheObj, meta, rating, secondary, wishlisted } = blocks;
  const bi = findBasicInfo(cacheObj);
  const basic = (bi?.data ?? {}) as Record<string, any>;
  const stats =
    (bi ? (resolveRef(cacheObj[`$${bi.key}.stats`], cacheObj) as Record<string, any>) : undefined) ?? {};
  const txStats =
    (bi ? (resolveRef(cacheObj[`$${bi.key}.txStats`], cacheObj) as Record<string, any>) : undefined) ?? {};

  const shopName = str(basic.shopName);
  let title = str(meta['og:title']);
  title = title.replace(/\s*\|\s*Tokopedia\s*$/i, '').trim();
  if (shopName && title.endsWith(` di ${shopName}`)) title = title.slice(0, -` di ${shopName}`.length).trim();

  const { summary: variantSummary, tiers, models } = pdpVariants(cacheObj, str(basic.productID));
  const priceIdr =
    num(meta['product:price:amount']) || models.reduce((min, m) => Math.min(min, m.price / 100000), Infinity) || 0;
  const prices = models.map((m) => m.price / 100000).filter((n) => Number.isFinite(n) && n > 0);
  const ranged = prices.length > 1 && Math.min(...prices) !== Math.max(...prices);
  const specs = extractSpecs(cacheObj);
  const brand = specs.find((s) => /^(brand|merek)$/i.test(s.title))?.value;
  const ratingData = rating?.data?.productrevGetProductRatingAndTopics?.rating;
  const shopInfo = (secondary?.data?.pdpMainInfo?.data?.shopInfo ?? {}) as Record<string, any>;
  const stockTotal = models.reduce((sum, m) => sum + (typeof m.stock === 'number' ? m.stock : 0), 0);

  const item: PdpItem = {
    item_id: num(variantSummary.parentId) || num(basic.productID),
    shop_id: str(basic.shopID),
    title,
    models: models.length ? models : undefined,
    tier_variations: tiers.length ? tiers : undefined,
    brand: brand || undefined,
    condition: basic.condition === 'NEW' ? 1 : basic.condition ? 2 : undefined,
    currency: 'IDR',
    item_rating: {
      rating_star: num(ratingData?.ratingScore) || num(stats.rating),
      rating_count: [],
    },
    shop_location: str(meta['twitter:data2']) || undefined,
    categories: extractBreadcrumb(cacheObj).map((c) => ({ display_name: c.name })),
    description: extractDescription(cacheObj) ?? meta['og:description'],
    stock: stockTotal > 0 ? stockTotal : undefined,
    normal_stock: stockTotal > 0 ? stockTotal : undefined,
    historical_sold: num(txStats.countSold) || undefined,
    is_official_shop: shopInfo.shopTier === 2 || undefined,
  };

  const priceComp = findPriceComponent(cacheObj) as Record<string, any> | null;
  const slashIdr = parseIdr(str(priceComp?.slashPriceFmt)) ?? num(priceComp?.value) ?? priceIdr;
  return {
    data: {
      item,
      product_price: {
        price: {
          single_value: priceIdr * 100000,
          range_min: ranged ? Math.min(...prices) * 100000 : -1,
          range_max: ranged ? Math.max(...prices) * 100000 : -1,
        },
        price_before_discount: {
          single_value: slashIdr * 100000,
          range_min: -1,
          range_max: -1,
        },
      },
      product_review: {
        total_rating_count: ratingData?.totalRating ?? num(stats.countReview) ?? undefined,
        cmt_count: num(stats.countTalk) || undefined,
        sold_count_display: str(txStats.itemSoldFmt) || undefined,
        liked: wishlisted,
      },
      product_attributes: {
        attrs: specs.map((s, i) => ({ name: s.title, value: s.value, id: i + 1 })),
      },
      product_shipping: assembleShipping(secondary),
      shop_detailed: {
        shopid: str(basic.shopID),
        name: shopName || str(shopInfo.name),
        rating_star: num(shopInfo.rating) || undefined,
        response_rate: num(shopInfo.responseRate) || undefined,
        follower_count: num(shopInfo.followerCount) || undefined,
        item_count: num(shopInfo.productCount) || undefined,
        is_official_shop: shopInfo.shopTier === 2 || undefined,
        is_preferred_plus_seller: shopInfo.shopTier === 3 || undefined,
        is_verified: false,
      },
    },
  };
}

function findPriceComponent(cacheObj: Record<string, unknown>): Record<string, unknown> | null {
  const prefix = Object.keys(cacheObj)
    .find((k) => k.includes('pdpMainInfo') && k.includes('.components.'))
    ?.split('.components.')[0];
  if (!prefix) return null;
  for (let i = 0; i < 30; i++) {
    const v = cacheObj[`${prefix}.components.${i}.data.0.price`];
    if (v && typeof v === 'object') return v as Record<string, unknown>;
  }
  return null;
}

function assembleShipping(secondary: Record<string, any> | undefined): PdpShipping {
  const data = (secondary?.data?.pdpMainInfo?.data ?? {}) as Record<string, any>;
  const shipping = (data.shippingInfo ?? data.shipping ?? {}) as Record<string, any>;
  const fee = shipping.shippingFee ?? shipping.fee;
  const feeIdr = typeof fee === 'number' ? fee : parseIdr(String(fee ?? ''));
  const minSpend = shipping.freeShippingMinSpend ?? shipping.minSpend;
  const minSpendIdr = typeof minSpend === 'number' ? minSpend : parseIdr(String(minSpend ?? ''));
  const channels = Array.isArray(shipping.channels) ? shipping.channels : [];
  return {
    free_shipping:
      shipping.freeShipping || minSpendIdr
        ? {
            has_fss: Boolean(shipping.freeShipping),
            min_spend: minSpendIdr
              ? { single_value: minSpendIdr * 100000, range_min: -1, range_max: -1 }
              : undefined,
          }
        : undefined,
    shipping_fee_info:
      feeIdr || shipping.shipFrom
        ? {
            ship_from_location: str(shipping.shipFrom) || undefined,
            price: feeIdr
              ? { single_value: feeIdr * 100000, range_min: -1, range_max: -1 }
              : undefined,
          } as any
        : undefined,
    ungrouped_channel_infos: channels.slice(0, 3).map((c: any) => ({
      name: str(c.name),
      channel_delivery_info: { edt_text: str(c.edtText ?? c.estimate) || null },
    })),
  } as any;
}
