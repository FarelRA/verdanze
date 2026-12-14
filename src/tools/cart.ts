/**
 * Cart tools.
 *
 * Every change goes through Tokopedia’s own UI (the product page’s
 * add-to-cart button, the cart page’s quantity input and remove button),
 * never a hand-crafted request, and nothing here ever checks out or pays.
 */
import { z } from 'zod';
import {
  collectedJson,
  gqlEntry,
  verdanzeCaptureAll,
  verdanzeUrl,
} from '../api/client.js';
import { waitForCollected } from '../browser/capture.js';
import { BASE_URL, CURRENCY } from '../browser/config.js';
import { clickTextElement, exactly } from '../browser/buttons.js';
import { ToolError } from '../utils/errors.js';
import { numericId, defineTool } from './shared.js';
import { formatCart, summarizeCart } from './cart/format.js';
import {
  acceptedUpdates,
  cartBlocksFromPayload,
  cartLines,
  matchCartLine,
  removeCartLine,
  stepCartLine,
  waitForCartRow,
} from './cart/rows.js';
import { addToCart as addToCartFlow } from './cart/buy-box.js';
import { resolvePdpUrl } from './product.js';
import { productArgs } from './shared.js';
import type { CartItem, TokopediaCartPayload } from './cart/types.js';

const CART_OPS = ['cart_revamp_v4', 'update_cart_v2', 'set_cartlist_checkbox_state'];

function linesOf(payload: unknown): CartItem[] {
  return cartLines(cartBlocksFromPayload(gqlEntry<TokopediaCartPayload>(payload)));
}

function displayName(item: CartItem): string {
  return `${item.name}${item.model_name ? ` (${item.model_name})` : ''}`;
}

function lineUrl(item: CartItem): string {
  return item.url ?? `${BASE_URL}/product/${item.shopid}/${item.itemid}`;
}

export function registerCartTools(): void {
  defineTool(
    'get_cart',
    {
      description:
        'Read your Tokopedia cart: items grouped by shop, with variant, quantity, unit and line prices, ' +
        'model IDs, and which lines are ticked for checkout. Changes nothing.',
      inputSchema: {},
      outputSchema: {
        currency: z.string(),
        itemCount: z.number(),
        subtotal: z.number(),
        shops: z.array(
          z.object({
            shopId: z.string().nullable(),
            name: z.string(),
            items: z.array(
              z.object({
                itemId: z.string(),
                modelId: z.string().nullable(),
                name: z.string(),
                variant: z.string().nullable(),
                quantity: z.number(),
                unitPrice: z.number(),
                lineTotal: z.number(),
                priceBeforeDiscount: z.number().nullable(),
                ticked: z.boolean(),
                url: z.string(),
              }),
            ),
          }),
        ),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const payload = await verdanzeCaptureAll(verdanzeUrl('/cart'), {
        apiMatches: ['cart_revamp_v4'],
        interact: (_page, got) =>
          collectedJson<unknown>(got, 'cart_revamp_v4', {
            timeoutMs: 30000,
            orThrow: new ToolError('The cart did not load.'),
          }),
      });
      const blocks = cartBlocksFromPayload(gqlEntry<TokopediaCartPayload>(payload));
      return { text: formatCart(blocks, CURRENCY), data: summarizeCart(blocks, CURRENCY) };
    },
  );

  defineTool(
    'add_to_cart',
    {
      description:
        "Add a product to your Tokopedia cart by clicking the product page's own " +
        '"Add to Cart" button. Never checks out or pays. For a listing with variants, call get_product_variants ' +
        'first and pass the exact modelId. Without it, nothing is added. Call this only when the user asks for it.',
      inputSchema: {
        ...productArgs,
        modelId: numericId(
          'Exact model_id from get_product_variants. Required when the listing has variants.',
        ).optional(),
        quantity: z
          .number()
          .int()
          .min(1)
          .max(20)
          .default(1)
          .describe('Quantity to add, 1-20 (default: 1)'),
      },
      outputSchema: {
        shopId: z.string(),
        itemId: z.string(),
        url: z.string(),
        title: z.string(),
        variant: z.string().nullable(),
        quantity: z.number(),
        unitPrice: z.number().nullable(),
        lineTotal: z.number().nullable(),
        currency: z.string(),
        modelId: z.string().nullable(),
        recordedModelId: z.string().nullable(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    ({ modelId, quantity, ...product }) =>
      addToCartFlow(resolvePdpUrl(product), modelId, quantity),
  );

  defineTool(
    'update_cart_item',
    {
      description:
        'Change the quantity of a line already in the cart, or remove it ' +
        "with quantity=0, through the cart page's own quantity input and remove button. Get itemId and modelId " +
        'from get_cart. Call this only when the user asks for it.',
      inputSchema: {
        itemId: numericId('Numeric item ID of the cart line (from get_cart)'),
        modelId: numericId(
          'model_id of the cart line (from get_cart). Required when the item is in the cart in several variants.',
        ).optional(),
        quantity: z
          .number()
          .int()
          .min(0)
          .max(999)
          .describe(
            'New quantity; 0 removes the line.',
          ),
      },
      outputSchema: {
        itemId: z.string(),
        modelId: z.string().nullable(),
        name: z.string(),
        quantity: z.number(),
        appliedQuantity: z.number(),
        changed: z.boolean(),
        removed: z.boolean(),
        url: z.string(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    ({ itemId, modelId, quantity }) =>
      verdanzeCaptureAll(verdanzeUrl('/cart'), {
        apiMatches: CART_OPS,
        interact: async (page, got) => {
          const initial = await collectedJson<unknown>(got, 'cart_revamp_v4', {
            timeoutMs: 30000,
            orThrow: new ToolError('The cart did not load. Nothing was changed.'),
          });
          const lines = linesOf(initial);
          let item: CartItem;
          try {
            item = matchCartLine(lines, { itemId, modelId });
          } catch (e) {
            const candidates = lines
              .filter((l) => String(l.itemid) === itemId)
              .map((l) => `${l.shopid}/${l.itemid}${l.modelid ? ` (model_id ${l.modelid})` : ''} "${l.name}" ×${l.quantity}`)
              .join('; ');
            return {
              text:
                `ℹ️ ${e instanceof Error ? e.message : String(e)} Nothing was changed.` +
                (candidates ? ` Matching cart lines: ${candidates}.` : ` Cart lines: ${lines.map((l) => `${l.shopid}/${l.itemid}`).join(', ') || 'none'}.`),
              data: {
                itemId,
                modelId: modelId ?? null,
                name: '',
                quantity,
                appliedQuantity: 0,
                changed: false,
                removed: false,
                url: `${BASE_URL}/cart`,
              },
            };
          }
          const name = displayName(item);
          const reply = (appliedQuantity: number, changed: boolean, removed: boolean, text: string) => ({
            text,
            data: {
              itemId,
              modelId: modelId ?? null,
              name,
              quantity,
              appliedQuantity,
              changed,
              removed,
              url: lineUrl(item),
            },
          });
          const diff = quantity - item.quantity;
          if (quantity !== 0 && diff === 0) {
            return reply(quantity, false, false, `ℹ️ Quantity is already ${quantity}. Nothing was changed.`);
          }
          await waitForCartRow(page, item.name);

          const refetch = async (): Promise<CartItem[]> => {
            const before = got.filter((c) => c.url.includes('cart_revamp_v4')).length;
            await page.goto(verdanzeUrl('/cart'), { waitUntil: 'domcontentloaded', timeout: 60000 });
            await waitForCollected(
              got,
              (c) => c.filter((x) => x.url.includes('cart_revamp_v4')).length > before,
              30000,
            );
            const latest = got.filter((c) => c.url.includes('cart_revamp_v4')).at(-1)?.json;
            return linesOf(latest);
          };
          const findLine = (ls: CartItem[]) =>
            item.cartId !== undefined
              ? ls.find((l) => l.cartId === item.cartId)
              : ls.find((l) => String(l.itemid) === String(item.itemid) && String(l.modelid) === String(item.modelid));

          if (quantity === 0) {
            if (!(await removeCartLine(page, item.name))) {
              throw new ToolError('Could not find this line’s remove button. Nothing was changed.');
            }
            // A confirmation popup may follow the trash click.
            for (let i = 0; i < 10; i++) {
              if (await clickTextElement(page, exactly('Hapus')).catch(() => false)) break;
              await page.waitForTimeout(500);
            }
            await page.waitForTimeout(2000);
            const after = await refetch();
            if (findLine(after)) {
              throw new ToolError(`Tokopedia did not confirm removing ${name}.`);
            }
            return reply(0, true, true, `🗑 Removed from your cart: ${name}\n🔗 ${lineUrl(item)}`);
          }

          // One stepper click per quantity step, each confirmed by an
          // accepted update naming this line at the new quantity. The
          // quantity input itself does not commit a filled value: the
          // page fires its update with the state it already had. Cart
          // reads can lag an accepted update, so the accepted responses,
          // not a re-read, are the verdict.
          await page.waitForTimeout(5000);
          const plus = diff > 0;
          let appliedSteps = 0;
          for (let step = 1; step <= Math.abs(diff); step++) {
            const target = item.quantity + (plus ? step : -step);
            const before = acceptedUpdates(got, item.cartId, target);
            if (!(await stepCartLine(page, item.name, plus))) break;
            const confirmed = await waitForCollected(
              got,
              (c) => acceptedUpdates(c, item.cartId, target) > before,
              12000,
            ).catch(() => false);
            if (!confirmed) break;
            appliedSteps++;
          }
          const applied = item.quantity + (plus ? appliedSteps : -appliedSteps);
          return applied === quantity
            ? reply(applied, true, false, `✅ ${name}: quantity ${item.quantity} → ${quantity}\n🔗 ${lineUrl(item)}`)
            : reply(
                applied,
                appliedSteps > 0,
                false,
                `⚠️ ${name}: only reached quantity ${applied} of ${quantity} (stock or a purchase limit may cap it).\n🔗 ${lineUrl(item)}`,
              );
        },
      }),
  );
}
