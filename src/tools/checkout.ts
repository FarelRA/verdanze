/**
 * Checkout preview: what chosen cart lines would cost, as Tokopedia’s own
 * checkout page computes it, without ordering anything.
 *
 * The rules that keep it from buying or leaking, enforced here:
 *  - Nothing on the checkout page is ever clicked (the pay button sits
 *    there). The page is left as soon as its checkout response is read.
 *  - Lines are ticked with the cart page’s own checkboxes, and the cart’s
 *    ticks are put back as they were afterwards.
 *  - Only the fields of CheckoutPreview leave this module. The response
 *    also holds the buyer’s address, phone, name, and payment method;
 *    none of it is read into the result.
 */
import type { Page } from 'playwright-core';
import { z } from 'zod';
import {
  collectedJson,
  gqlEntry,
  verdanzeCaptureAll,
  verdanzeUrl,
} from '../api/client.js';
import { clickButton, clickTextElement, exactly } from '../browser/buttons.js';
import { CURRENCY } from '../browser/config.js';
import { waitForCollected } from '../browser/capture.js';
import type { CollectedResponse } from '../browser/capture.js';
import { NotedError, ToolError } from '../utils/errors.js';
import { numericId, defineTool } from './shared.js';
import { cartBlocksFromPayload, cartLines, waitForCartRow } from './cart/rows.js';
import type { TokopediaCartPayload } from './cart/types.js';
import { checkoutPreviewFrom, formatCheckoutPreview } from './checkout/preview.js';
import {
  CHECKOUT_BUTTON,
  assertOffCheckout,
  lineKey,
  linesToPreviewPartial,
  restoreSelection,
  toggleLine,
  togglesFor,
} from './checkout/ticks.js';
import type { CheckoutPreview } from './checkout/preview.js';
import type { CheckoutSelection } from './checkout/ticks.js';

const isCheckoutPayload = (c: CollectedResponse): boolean =>
  c.url.includes('marketplace_checkout_page');

/** Tick the chosen lines, read Tokopedia’s checkout figures, then put the ticks back. */
export async function priceSelectedLines(
  page: Page,
  got: CollectedResponse[],
  selection: CheckoutSelection,
  note: { text: string; extra?: string },
): Promise<CheckoutPreview> {
  const initial = await collectedJson<unknown>(got, 'cart_revamp_v4', {
    timeoutMs: 30000,
    orThrow: new ToolError('The cart did not load. Nothing was changed.'),
  });
  const lines = cartLines(cartBlocksFromPayload(gqlEntry<TokopediaCartPayload>(initial)));
  const wasTicked = new Set(lines.filter((l) => l.checkout).map(lineKey));
  const { matched: wanted, skipped } = linesToPreviewPartial(lines, selection);
  if (!wanted.length) {
    note.extra =
      selection === 'selected'
        ? `ℹ️ No cart lines are ticked, so nothing was priced. Tick lines in the cart or pass explicit items. Cart lines: ${lines.map((l) => `${l.shopid}/${l.itemid}${l.modelid ? ` (model_id ${l.modelid})` : ''} "${l.name}"${l.checkout ? ' (ticked)' : ''}`).join('; ') || 'cart is empty'}.`
        : `ℹ️ None of the requested lines are in the cart. Skipped: ${skipped.map((s) => `${s.ref} — ${s.reason}`).join('; ')}`;
    return {
      shops: [],
      breakdown: [],
      protection: null,
      coinsUsed: 0,
      voucher: null,
      totalPayable: 0,
      canCheckout: false,
    };
  }
  if (skipped.length) {
    note.extra = `ℹ️ Skipped lines not in the cart: ${skipped.map((s) => `${s.ref} — ${s.reason}`).join('; ')}`;
  }
  const want = new Set(wanted.map(lineKey));
  await waitForCartRow(page, wanted[0].name);

  try {
    const toggles = togglesFor(lines, want);
    for (const line of toggles) {
      if (!(await toggleLine(page, got, line, lines))) {
        throw new ToolError(`Could not tick "${line.name}" in the cart. Nothing was ordered.`);
      }
    }
    if (toggles.length) await page.waitForTimeout(1000);
    assertOffCheckout(page);
    if (!(await clickButton(page, CHECKOUT_BUTTON))) {
      throw new ToolError(
        'Could not find an enabled Checkout button in the cart. Nothing was ordered.',
      );
    }
    // Address selection comes first; the saved default address is chosen
    // there, never edited.
    await waitForCollected(got, (c) => c.some(isCheckoutPayload), 15000).catch(() => false);
    await clickTextElement(page, exactly('Pilih')).catch(() => false);
    const payload = await collectedJson<unknown>(got, 'marketplace_checkout_page', {
      timeoutMs: 45000,
      orThrow: new ToolError('Tokopedia did not open its checkout page. Nothing was ordered.'),
    });
    return checkoutPreviewFrom(gqlEntry(payload));
  } finally {
    note.text = await restoreSelection(page, got, wasTicked);
  }
}

async function previewCheckout(selection: CheckoutSelection) {
  const note: { text: string; extra?: string } = { text: '' };
  try {
    const preview = await verdanzeCaptureAll(verdanzeUrl('/cart'), {
      apiMatches: ['cart_revamp_v4', 'set_cartlist_checkbox_state', 'marketplace_checkout_page'],
      interact: (page, got) => priceSelectedLines(page, got, selection, note),
    });
    return {
      text:
        formatCheckoutPreview(preview, CURRENCY) +
        (note.extra ? `\n${note.extra}` : '') +
        (note.text ? `\n${note.text}` : ''),
      data: {
        ...preview,
        currency: CURRENCY,
        restored: note.text === '',
        restoreNote: note.text || null,
      },
    };
  } catch (e) {
    // Whatever went wrong, a cart left with different ticks has to be said.
    throw note.text ? new NotedError(e, note.text) : e;
  }
}

export function registerCheckoutTools(): void {
  defineTool(
    'preview_checkout',
    {
      description:
        "Price cart lines the way Tokopedia's checkout page does, without placing an order: " +
        'merchandise subtotal, shipping per shop (courier and delivery days), service fee, damage protection, ' +
        'vouchers and coins applied, and the total payable. It ticks the chosen lines in the cart, opens the ' +
        'checkout page, reads the figures, leaves without clicking anything there, and puts the cart ticks back ' +
        'as they were. Shipping is priced to the saved default address. The items must already be in the cart ' +
        '(see get_cart).',
      inputSchema: {
        items: z
          .union([
            z.literal('selected'),
            z
              .array(
                z.object({
                  shopId: numericId('Shop ID of the cart line (from get_cart)'),
                  itemId: numericId('Item ID of the cart line (from get_cart)'),
                  modelId: numericId(
                    'model_id of the cart line. Required when the item is in the cart in several variants.',
                  ).optional(),
                }),
              )
              .min(1)
              .max(20),
          ])
          .describe(
            'The cart lines to price, or "selected" for the lines already ticked in the cart',
          ),
      },
      outputSchema: {
        currency: z.string(),
        shops: z.array(
          z.object({
            name: z.string(),
            items: z.array(
              z.object({
                name: z.string(),
                variant: z.string().nullable(),
                quantity: z.number(),
                price: z.number(),
              }),
            ),
            shippingFee: z.number(),
            courier: z.string().nullable(),
            deliveryDays: z.string().nullable(),
          }),
        ),
        breakdown: z.array(z.object({ label: z.string(), amount: z.number() })),
        protection: z.object({ name: z.string(), amount: z.number() }).nullable(),
        coinsUsed: z.number(),
        voucher: z.object({ code: z.string().nullable(), discount: z.number() }).nullable(),
        totalPayable: z.number(),
        canCheckout: z.boolean(),
        restored: z.boolean(),
        restoreNote: z.string().nullable(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    ({ items }) => previewCheckout(items),
  );
}
