import { findPdpMainInfoPrefix, hasUnresolvedRef, resolveJson, resolveRef } from './apolloCache.js';

/** One option along one variation axis (e.g. "Black" along the "Warna" axis). */
export interface VariantOption {
  optionId: string;
  value: string;
  hexColor: string;
  stock: string | null;
}

/** One axis of variation (e.g. "Warna", "Size", "Storage"). */
export interface VariantAxis {
  name: string;
  identifier: string;
  options: VariantOption[];
}

/** One concrete buyable variant combination (one child SKU). */
export interface VariantSku {
  productId: string;
  priceFmt: string;
  price: number;
  slashPriceFmt: string;
  discountPercentage: number;
  optionIds: string[];
  optionNames: string[];
  productName: string;
  productUrl: string;
  stock: string | null;
  isBuyable: boolean;
  isCod: boolean;
  imageUrl: string;
}

export interface ProductVariantSummary {
  productId: string;
  parentId: string;
  hasVariants: boolean;
  axes: VariantAxis[];
  skus: VariantSku[];
  priceVariesByVariant: boolean;
}

function extractAxes(
  cacheObj: Record<string, unknown>,
  prefix: string,
  componentIdx: number,
): VariantAxis[] {
  const axes: VariantAxis[] = [];
  for (let ai = 0; ai < 10; ai++) {
    const raw = cacheObj[`${prefix}.components.${componentIdx}.data.0.variants.${ai}`];
    if (!raw || typeof raw !== 'object') continue;
    const axis = raw as Record<string, unknown>;
    const options: VariantOption[] = [];
    const rawOptions = axis.option;
    if (Array.isArray(rawOptions)) {
      for (let oi = 0; oi < rawOptions.length; oi++) {
        const optRaw = resolveRef(rawOptions[oi], cacheObj);
        if (!optRaw || typeof optRaw !== 'object') continue;
        const opt = optRaw as Record<string, unknown>;
        options.push({
          optionId: String(opt.productVariantOptionID ?? ''),
          value: String(opt.value ?? ''),
          hexColor: String(opt.hex ?? ''),
          stock: opt.stock !== undefined ? String(opt.stock) : null,
        });
      }
    }
    axes.push({
      name: String(axis.name ?? ''),
      identifier: String(axis.identifier ?? ''),
      options,
    });
  }
  return axes;
}

function extractSkus(
  cacheObj: Record<string, unknown>,
  prefix: string,
  componentIdx: number,
): VariantSku[] {
  const skus: VariantSku[] = [];
  for (let si = 0; si < 200; si++) {
    const raw = cacheObj[`${prefix}.components.${componentIdx}.data.0.children.${si}`];
    if (!raw || typeof raw !== 'object') continue;
    const child = raw as Record<string, unknown>;

    const stockRaw =
      child.stock && typeof child.stock === 'object' && 'type' in child.stock
        ? resolveRef(child.stock, cacheObj)
        : child.stock;
    const stock =
      stockRaw && typeof stockRaw === 'object' && !hasUnresolvedRef(stockRaw)
        ? String((stockRaw as Record<string, unknown>).stock ?? '')
        : null;
    const isBuyable =
      stockRaw && typeof stockRaw === 'object' && !hasUnresolvedRef(stockRaw)
        ? (stockRaw as Record<string, unknown>).isBuyable !== false
        : false;

    const pictureRaw =
      child.picture && typeof child.picture === 'object' && 'type' in child.picture
        ? resolveRef(child.picture, cacheObj)
        : child.picture;
    const imageUrl =
      pictureRaw && typeof pictureRaw === 'object'
        ? String((pictureRaw as Record<string, unknown>).url ?? '')
        : '';

    const campaignRaw =
      child.campaignInfo && typeof child.campaignInfo === 'object'
        ? resolveRef(child.campaignInfo, cacheObj)
        : null;
    const discountPct =
      campaignRaw && typeof campaignRaw === 'object'
        ? Number((campaignRaw as Record<string, unknown>).discountPercentage ?? 0)
        : 0;

    skus.push({
      productId: String(child.productID ?? ''),
      priceFmt: String(child.priceFmt ?? ''),
      price: Number(child.price ?? 0),
      slashPriceFmt: String(child.slashPriceFmt ?? ''),
      discountPercentage: discountPct,
      optionIds: resolveJson(child.optionID).map(String),
      optionNames: resolveJson(child.optionName).map(String),
      productName: String(child.productName ?? ''),
      productUrl: String(child.productURL ?? ''),
      stock,
      isBuyable,
      isCod: Boolean(child.isCOD ?? false),
      imageUrl,
    });
  }
  return skus;
}

function priceVaries(skus: VariantSku[]): boolean {
  if (skus.length <= 1) return false;
  const first = skus[0].price;
  return skus.some((s) => s.price !== first);
}

function findDataComponentIdx(cacheObj: Record<string, unknown>, prefix: string): number | null {
  for (let ci = 0; ci < 30; ci++) {
    if (
      cacheObj[`${prefix}.components.${ci}.data.0.variants.0`] ||
      cacheObj[`${prefix}.components.${ci}.data.0.children.0`]
    ) {
      return ci;
    }
  }
  return null;
}

function hasAnyVariantFlag(cacheObj: Record<string, unknown>, prefix: string): boolean {
  for (let ci = 0; ci < 30; ci++) {
    const raw = cacheObj[`${prefix}.components.${ci}.data.0.variant`];
    if (raw && typeof raw === 'object') {
      const vc = raw as Record<string, unknown>;
      if (vc.isVariant === true) return true;
    }
  }
  return false;
}

function findParentId(cacheObj: Record<string, unknown>, prefix: string): string {
  for (let ci = 0; ci < 30; ci++) {
    const raw = cacheObj[`${prefix}.components.${ci}.data.0.variant`];
    if (raw && typeof raw === 'object') {
      const vc = raw as Record<string, unknown>;
      if (vc.parentID) return String(vc.parentID);
    }
  }
  return '';
}

/**
 * Extract variant information from a parsed Apollo cache object. Returns a
 * summary with `hasVariants: false` when the product has no variants or the
 * variant data cannot be located.
 */
export function extractVariants(
  cacheObj: Record<string, unknown>,
  productId: string,
): ProductVariantSummary {
  const empty = (): ProductVariantSummary => ({
    productId,
    parentId: '',
    hasVariants: false,
    axes: [],
    skus: [],
    priceVariesByVariant: false,
  });

  const prefix = findPdpMainInfoPrefix(cacheObj);
  if (!prefix) return empty();

  const hasVariants = hasAnyVariantFlag(cacheObj, prefix);
  const dataCi = findDataComponentIdx(cacheObj, prefix);
  if (!hasVariants && dataCi === null) return empty();
  if (dataCi === null) {
    return { ...empty(), hasVariants: true, parentId: findParentId(cacheObj, prefix) };
  }

  const axes = extractAxes(cacheObj, prefix, dataCi);
  const skus = extractSkus(cacheObj, prefix, dataCi);
  const parentId = findParentId(cacheObj, prefix);
  if (!hasVariants && axes.length === 0 && skus.length === 0) return empty();

  return {
    productId,
    parentId,
    hasVariants: true,
    axes,
    skus,
    priceVariesByVariant: priceVaries(skus),
  };
}
