import type { Page } from 'playwright-core';
import { pollUntil } from '../../browser/capture.js';
import type { CollectedResponse } from '../../browser/capture.js';
import { ToolError } from '../../utils/errors.js';
import { gqlEntry } from '../../api/client.js';
import type { CartBlock, CartItem, TokopediaCartPayload } from './types.js';

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Parse an IDR amount that may arrive as a number or formatted string into raw IDR. */
function idrOf(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const digits = v.replace(/[^0-9]/g, '');
    if (digits) return Number(digits);
  }
  return undefined;
}

/**
 * Normalize a `cart_revamp_v4` payload into cart blocks grouped by shop.
 * Each shop group carries its lines under nested cart_details arrays;
 * unavailable lines are appended after available ones.
 */
export function cartBlocksFromPayload(payload: TokopediaCartPayload): CartBlock[] {
  const data = gqlEntry<any>(payload)?.data?.cart_revamp_v4?.data ?? {};
  const groups: any[] = [
    ...(data?.available_section?.available_group ?? []),
    ...(Array.isArray(data?.unavailable_section) ? data.unavailable_section : []),
  ];
  const blocks: CartBlock[] = [];
  for (const g of groups) {
    const shop = (g?.group_shop_v2_cart?.[0]?.shop ?? {}) as Record<string, any>;
    // shop_id arrives as an exact string; shop_id_int is a JSON number that
    // has already lost precision on ids past 2^53.
    const shopId = str(shop.shop_id ?? shop.shop_id_int);
    const shopName = str(shop.shop_name ?? g?.group_information?.name) || 'Shop';
    const items: CartItem[] = [];
    const subGroups: any[] = Array.isArray(g?.group_shop_v2_cart) ? g.group_shop_v2_cart : [];
    for (const sub of subGroups) {
      const details: any[] = sub?.cart_details ?? [];
      for (const detail of details) {
        for (const raw of detail?.products ?? []) {
          const priceIdr =
            idrOf(raw.product_price_data?.final_price ?? raw.product_price) ?? 0;
          const beforeIdr = idrOf(raw.product_price_data?.base_price);
          // Variant lines name their parent listing; plain lines carry
          // parent_id "0" and are their own item.
          const parentId = str(raw.parent_id ?? raw.parent_id_int);
          const productId = str(raw.product_id ?? raw.product_id_int);
          items.push({
            itemid: parentId && parentId !== '0' ? parentId : productId,
            shopid: shopId,
            modelid: productId || undefined,
            cartId: num(raw.cart_id) || undefined,
            name: str(raw.product_name ?? raw.name),
            model_name: str(raw.variant_name ?? raw.variation_name ?? raw.variant) || null,
            price: priceIdr * 100000,
            price_before_discount:
              beforeIdr && beforeIdr > priceIdr ? beforeIdr * 100000 : null,
            quantity: num(raw.product_quantity ?? raw.quantity ?? raw.qty) || 1,
            currency: 'IDR',
            checkout: raw.checkbox_state === true || raw.checkbox_state === 1 || raw.checkbox_state === 'true',
            url: str(raw.product_url).split('?')[0] || undefined,
          });
        }
      }
    }
    if (items.length) blocks.push({ shops: [{ shopid: shopId, shopname: shopName }], items });
  }
  return blocks;
}

export const cartLines = (blocks: CartBlock[]): CartItem[] => blocks.flatMap((b) => b.items ?? []);

/** The one cart line a call points at. Throws unless exactly one line matches. */
export function matchCartLine(
  lines: CartItem[],
  { shopId, itemId, modelId }: { shopId?: string; itemId: string; modelId?: string },
): CartItem {
  const matches = lines.filter(
    (l) =>
      (shopId === undefined || String(l.shopid) === shopId) &&
      String(l.itemid) === itemId &&
      (modelId === undefined || String(l.modelid) === modelId),
  );
  if (matches.length === 0) {
    throw new ToolError(
      `Item ${shopId ? `${shopId}/` : ''}${itemId}${modelId ? ` (model_id ${modelId})` : ''} is not in your cart (see get_cart). Nothing was changed.`,
    );
  }
  if (matches.length > 1) {
    throw new ToolError(
      `Item ${itemId} is in your cart in ${matches.length} variants. Pass the exact \`modelId\` from get_cart. Nothing was changed.`,
    );
  }
  return matches[0];
}

/**
 * Runs in the page. Finds the cart row holding a product name and its
 * checkbox, then clicks the checkbox only when its state differs from
 * `want`. Returns whether a matching row was found. Top-level on
 * purpose: Playwright serializes this function into the page.
 */
function setLineCheckbox({
  name,
  want,
}: {
  name: string;
  want: boolean;
}): { found: boolean; clicked: boolean } {
  const boxes = Array.from(document.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
  for (const box of boxes) {
    let row: HTMLElement | null = box.parentElement;
    for (let depth = 0; depth < 10 && row; depth++) {
      if ((row.textContent || '').includes(name) && row.querySelectorAll('input[type="checkbox"]').length === 1) {
        if (box.checked !== want && !box.disabled) {
          box.click();
          return { found: true, clicked: true };
        }
        return { found: true, clicked: false };
      }
      row = row.parentElement;
    }
  }
  return { found: false, clicked: false };
}

/** Set one cart line’s checkbox to the wanted state, matched by product name. */
export function setCartLineChecked(
  page: Page,
  name: string,
  want: boolean,
): Promise<{ found: boolean; clicked: boolean }> {
  return page.evaluate(setLineCheckbox, { name, want });
}

/** Whether a cart row for this product name has rendered yet. */
export const waitForCartRow = (page: Page, name: string): Promise<boolean> =>
  pollUntil(async () => (await currentChecked(page, name)) !== null, {
    timeoutMs: 8000,
    intervalMs: 200,
  });

/**
 * Runs in the page. Reads a matching row checkbox state without clicking.
 * Top-level on purpose, same serialization rule as setLineCheckbox.
 */
function readLineCheckbox({ name }: { name: string }): boolean | null {
  const boxes = Array.from(document.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
  for (const box of boxes) {
    let row: HTMLElement | null = box.parentElement;
    for (let depth = 0; depth < 10 && row; depth++) {
      if ((row.textContent || '').includes(name) && row.querySelectorAll('input[type="checkbox"]').length === 1) {
        return box.checked;
      }
      row = row.parentElement;
    }
  }
  return null;
}

export function currentChecked(page: Page, name: string): Promise<boolean | null> {
  return page.evaluate(readLineCheckbox, { name });
}

/**
 * Runs in the page. Index, among all quantity inputs, of the one in the
 * row matching a product name, or -1. Top-level on purpose.
 */
function lineQuantityIndex({ name }: { name: string }): number {
  const inputs = Array.from(document.querySelectorAll('input[type="number"]')) as HTMLInputElement[];
  for (let i = 0; i < inputs.length; i++) {
    let row: HTMLElement | null = inputs[i].parentElement;
    for (let depth = 0; depth < 10 && row; depth++) {
      if ((row.textContent || '').includes(name) && row.querySelectorAll('input[type="number"]').length === 1) {
        return i;
      }
      row = row.parentElement;
    }
  }
  return -1;
}

/**
 * Click one cart line's plus or minus stepper. The steppers are icon-only
 * buttons, told apart by their SVG paths (plus starts M12.75, minus
 * M17.41); every row carries exactly one of each in input order, so the
 * input index addresses the stepper. A locator click waits for the
 * button to be actionable, which a scripted click before hydration does
 * not survive. Returns false when the row has no stepper.
 */
export async function stepCartLine(page: Page, name: string, plus: boolean): Promise<boolean> {
  const index = await page.evaluate(lineQuantityIndex, { name });
  if (index < 0) return false;
  const selector = plus
    ? 'button:has(svg path[d^="M12.75 6.67"])'
    : 'button:has(svg path[d^="M17.41 12.5"])';
  return page
    .locator(selector)
    .nth(index)
    .click({ timeout: 8000 })
    .then(() => true)
    .catch(() => false);
}

/**
 * Accepted update_cart_v2 calls that set this cart line to `quantity`.
 * The line is named by its cart_id in the request body, and the response
 * must report the update OK; anything else does not count.
 */
export function acceptedUpdates(
  got: CollectedResponse[],
  cartId: number | undefined,
  quantity: number,
): number {
  if (cartId === undefined) return 0;
  let count = 0;
  for (const c of got) {
    if (!c.url.includes('update_cart_v2')) continue;
    const entry = (Array.isArray(c.json) ? c.json[0] : c.json) as Record<string, any> | null;
    const update = entry?.data?.update_cart_v2;
    if (update && (update.status !== 'OK' || update.data?.status !== true)) continue;
    if ((c.json as { error?: unknown } | null)?.error) continue;
    try {
      const body = JSON.parse(c.postData) as Array<Record<string, any>>;
      const entries = Array.isArray(body) ? body : [body];
      for (const e of entries) {
        const carts = e?.variables?.carts;
        if (!Array.isArray(carts)) continue;
        for (const cart of carts) {
          if (String(cart.cart_id) === String(cartId) && num(cart.quantity) === quantity) count++;
        }
      }
    } catch {
      // Unparsable body: not a confirmation.
    }
  }
  return count;
}

/**
 * Runs in the page. Clicks the remove (trash) icon button in the row
 * matching a product name, identified by its trash-can SVG path.
 * Top-level on purpose, same serialization rule as the helpers above.
 */
function clickLineRemove({ name }: { name: string }): boolean {
  const boxes = Array.from(document.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
  for (const box of boxes) {
    let row: HTMLElement | null = box.parentElement;
    for (let depth = 0; depth < 10 && row; depth++) {
      if ((row.textContent || '').includes(name) && row.querySelectorAll('input[type="checkbox"]').length === 1) {
        const btn = Array.from(row.querySelectorAll('button')).find((b) => {
          const d = b.querySelector('svg path')?.getAttribute('d') ?? '';
          return d.startsWith('M20 5.25');
        }) as HTMLElement | undefined;
        if (btn) { btn.click(); return true; }
        return false;
      }
      row = row.parentElement;
    }
  }
  return false;
}

export function removeCartLine(page: Page, name: string): Promise<boolean> {
  return page.evaluate(clickLineRemove, { name });
}

/**
 * Accepted set_cartlist_checkbox_state calls that left this cart line in
 * the `ticked` state. The line is named by its cart_id in the request.
 */
export function selectionUpdates(
  got: CollectedResponse[],
  cartId: number | undefined,
  ticked: boolean,
): number {
  if (cartId === undefined) return 0;
  let count = 0;
  for (const c of got) {
    if (!c.url.includes('set_cartlist_checkbox_state')) continue;
    if ((c.json as { error?: unknown } | null)?.error) continue;
    try {
      const body = JSON.parse(c.postData) as Array<Record<string, any>>;
      const entries = Array.isArray(body) ? body : [body];
      for (const e of entries) {
        const params = e?.variables?.params;
        if (!Array.isArray(params)) continue;
        for (const p of params) {
          if (num(p.cart_id) === cartId && Boolean(p.checkbox_state) === ticked) count++;
        }
      }
    } catch {
      // Unparsable body: not a confirmation.
    }
  }
  return count;
}
