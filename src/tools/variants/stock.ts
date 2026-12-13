import { formatCount } from '../../utils/format.js';
import type { PdpModel } from '../../api/types/product.js';

export interface VariantRow {
  modelId: number;
  name: string;
  /** Real amount × 100000. */
  price: number;
  priceBeforeDiscount?: number;
  /** Exact count, only present when the opt-in stock lookup ran. */
  stock?: number;
  /** Availability from the product data; the fallback when exact counts were not fetched. */
  inStock?: boolean;
  isPreOrder?: boolean;
}

/**
 * Normalise a listing’s models into display rows, folding in exact stock
 * counts when the caller gathered them (keyed by variant name).
 */
export function buildVariantRows(
  models: PdpModel[] | null | undefined,
  stockByName?: Map<string, number>,
): VariantRow[] {
  return (models ?? []).map((m) => {
    // `?? undefined` rather than `||`: a genuine 0 is a sold-out count, not a miss.
    const exact = stockByName?.get(m.name);
    return {
      modelId: m.model_id,
      name: m.name,
      price: m.price,
      priceBeforeDiscount: m.price_before_discount ?? undefined,
      stock: exact,
      inStock: m.has_stock ?? undefined,
      isPreOrder: m.extinfo?.is_pre_order,
    };
  });
}

export function stockLabel(r: VariantRow): string {
  if (r.stock !== undefined)
    return r.stock === 0 ? '❌ Out of stock' : `📦 ${formatCount(r.stock)} in stock`;
  if (r.inStock === true) return '✅ In stock';
  if (r.inStock === false) return '❌ Out of stock';
  return '📦 Stock unknown';
}
