import type { Page } from 'playwright-core';
import { verdanzeUrl } from '../../api/client.js';
import { waitForCollected } from '../../browser/capture.js';
import type { CollectedResponse } from '../../browser/capture.js';
import { ToolError } from '../../utils/errors.js';
import { cartLines, matchCartLine } from '../cart/rows.js';
import { selectionUpdates, setCartLineChecked, waitForCartRow } from '../cart/rows.js';
import { cartBlocksFromPayload } from '../cart/rows.js';
import { gqlEntry } from '../../api/client.js';
import type { CartItem, TokopediaCartPayload } from '../cart/types.js';

export type CheckoutSelection =
  'selected' | Array<{ shopId: string; itemId: string; modelId?: string }>;

export const lineKey = (l: CartItem): string => `${l.shopid}/${l.itemid}/${l.modelid ?? 0}`;

/** The lines to preview. Refuses anything that is not exactly one cart line. */
export function linesToPreview(lines: CartItem[], selection: CheckoutSelection): CartItem[] {
  if (selection === 'selected') {
    const ticked = lines.filter((l) => l.checkout);
    if (!ticked.length) {
      throw new ToolError(
        'No cart lines are ticked. Pass `items` to choose which lines to preview. Nothing was changed.',
      );
    }
    return ticked;
  }
  return selection.map((ref) => matchCartLine(lines, ref));
}

/**
 * Like linesToPreview, but per-line failures are collected instead of
 * aborting: preview what matches and report the rest. A nondeterministic
 * caller gets a priced subset plus the reasons others were skipped.
 */
export function linesToPreviewPartial(
  lines: CartItem[],
  selection: CheckoutSelection,
): { matched: CartItem[]; skipped: Array<{ ref: string; reason: string }> } {
  if (selection === 'selected') {
    return { matched: lines.filter((l) => l.checkout), skipped: [] };
  }
  const matched: CartItem[] = [];
  const skipped: Array<{ ref: string; reason: string }> = [];
  for (const ref of selection) {
    const label = `${ref.shopId}/${ref.itemId}${ref.modelId ? ` (model_id ${ref.modelId})` : ''}`;
    try {
      matched.push(matchCartLine(lines, ref));
    } catch (e) {
      skipped.push({ ref: label, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return { matched, skipped };
}

/** Lines whose checkbox must be clicked so that exactly `want` is ticked. */
export const togglesFor = (lines: CartItem[], want: Set<string>): CartItem[] =>
  lines.filter((l) => Boolean(l.checkout) !== want.has(lineKey(l)));

export const CHECKOUT_BUTTON = '^beli(\\s*\\(\\d+\\))?$';

const isCartPayload = (c: CollectedResponse): boolean => c.url.includes('cart_revamp_v4');

const cartPayloads = (got: CollectedResponse[]): CartItem[] => {
  const latest = got.filter(isCartPayload).at(-1)?.json;
  return latest ? cartLines(cartBlocksFromPayload(gqlEntry<TokopediaCartPayload>(latest))) : [];
};

/** Every click in this module goes through here, so none can land on the checkout page. */
export function assertOffCheckout(page: Page): void {
  if (new URL(page.url()).pathname.startsWith('/cart/checkout')) {
    throw new Error('Refusing to click anything on the checkout page.');
  }
}

export async function toggleLine(
  page: Page,
  got: CollectedResponse[],
  line: CartItem,
  lines: CartItem[],
): Promise<boolean> {
  assertOffCheckout(page);
  void lines;
  const want = !line.checkout;
  const before = selectionUpdates(got, line.cartId, want);
  await waitForCartRow(page, line.name);
  const { clicked } = await setCartLineChecked(page, line.name, want);
  return (
    clicked && (await waitForCollected(got, (c) => selectionUpdates(c, line.cartId, want) > before, 12000))
  );
}

const RESTORE_FAILED =
  "⚠️ Could not confirm that your cart's ticked lines are back as they were. Check them in the cart.";

/**
 * Put the ticks back and confirm they held: read the cart, click the lines that
 * differ from `ticked`, and read it again. A click Tokopedia acknowledged is
 * not proof, so only a read that needs no clicks counts as restored.
 */
export async function restoreTicks(
  read: () => Promise<CartItem[] | undefined>,
  toggle: (line: CartItem, lines: CartItem[]) => Promise<boolean>,
  ticked: Set<string>,
): Promise<boolean> {
  for (let round = 0; ; round++) {
    const lines = await read();
    if (!lines) return false;
    const off = togglesFor(lines, ticked);
    if (!off.length) return true;
    if (round === 2) return false;
    for (const line of off) if (!(await toggle(line, lines))) break;
  }
}

export async function restoreSelection(
  page: Page,
  got: CollectedResponse[],
  ticked: Set<string>,
): Promise<string> {
  const read = async (): Promise<CartItem[] | undefined> => {
    const seen = got.filter(isCartPayload).length;
    await page.goto(verdanzeUrl('/cart'), { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForCollected(got, (c) => c.filter(isCartPayload).length > seen, 30000);
    return cartPayloads(got);
  };
  try {
    const restored = await restoreTicks(
      read,
      (line) => toggleLine(page, got, line, []),
      ticked,
    );
    return restored ? '' : RESTORE_FAILED;
  } catch {
    return RESTORE_FAILED;
  }
}
