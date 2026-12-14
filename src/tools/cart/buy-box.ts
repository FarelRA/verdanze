import type { Page } from 'playwright-core';
import { checkVerdanzeJson, verdanzeCaptureAll } from '../../api/client.js';
import { assemblePdp, collectPdpBlocks } from '../../api/pdp.js';
import type { PdpItem, PdpModel } from '../../api/types/product.js';
import { clickForResponse, exactly, waitForButton } from '../../browser/buttons.js';
import { pollUntil } from '../../browser/capture.js';
import { CURRENCY } from '../../browser/config.js';
import { ToolError } from '../../utils/errors.js';
import { amount, formatPrice } from '../../utils/format.js';
import { optionTiers } from '../product/summary.js';
import { formatAdded } from './format.js';

/**
 * One option to click to select a model. `optional` marks a tier with a
 * single option: Tokopedia usually renders no selector for it, but gift/bonus
 * tiers do render one, and leaving it unclicked silently blocks Add to Cart
 * (the button stays enabled and does nothing). Optional clicks may be
 * skipped when no button is rendered; required ones must land.
 */
export interface OptionLabel {
  label: string;
  optional: boolean;
}

/** The option labels (one per real tier) that select `model` on the product page. */
export function modelOptionLabels(item: PdpItem, model: PdpModel): OptionLabel[] | null {
  const real = optionTiers(item);
  if (real.length === 0) return [];
  // tier_index is positional over every tier, placeholders included.
  const tiers = item.tier_variations ?? [];
  const indexes = model.extinfo?.tier_index ?? [];
  if (indexes.length !== tiers.length) return null;
  const picks = tiers.map((t, i) => (real.includes(t) ? t.options[indexes[i]] : ''));
  const valid = picks.every((l, i) => !real.includes(tiers[i]) || (l ?? '').trim() !== '');
  if (!valid) return null;
  return tiers.flatMap((t, i) =>
    real.includes(t) ? [{ label: picks[i], optional: t.options.length === 1 }] : [],
  );
}

const ADD_TO_CART = '\\+\\s*keranjang|tambah ke keranjang';


/**
 * Set the buy box quantity by clicking its "+", since the box itself is a React-owned
 * text input that ignores programmatic fills. Picking a variant re-renders the
 * box and resets it to 1, so this re-reads after every click and keeps going
 * until it shows the target; it throws rather than add a different quantity.
 */
/** Runs in the page: quantity input value beside the Tambah stepper. Top-level on purpose. */
function readQtyValue(): string | null {
  const btn = Array.from(document.querySelectorAll('button')).find((b) =>
    (b.getAttribute('aria-label') || '').toLowerCase().startsWith('tambah'),
  );
  let node: HTMLElement | null = btn?.parentElement ?? null;
  for (let depth = 0; depth < 6 && node; depth++) {
    const input = (node.querySelector('input[type="number"]') ?? node.querySelector('input')) as HTMLInputElement | null;
    if (input) return input.value;
    node = node.parentElement;
  }
  return null;
}

/** Runs in the page: clicks the Tambah/Kurangi stepper by aria label prefix. Top-level on purpose. */
function clickQtyButton(want: string): boolean {
  const btn = Array.from(document.querySelectorAll('button')).find((b) =>
    (b.getAttribute('aria-label') || '').toLowerCase().startsWith(want),
  ) as HTMLButtonElement | undefined;
  if (!btn || btn.disabled) return false;
  btn.click();
  return true;
}

/**
 * Set the buy box quantity by clicking its "+", re-reading the input after
 * every click until it shows the target; throws rather than add a
 * different quantity. Picking a variant resets it to 1.
 */
async function setQuantity(page: Page, quantity: number): Promise<number> {
  let shown = await page.evaluate(readQtyValue);
  // Selecting a variant re-renders the buy box; the quantity input reads
  // empty/0 until the refreshed box lands.
  if (shown === null || Number(shown) < 1) {
    await pollUntil(
      async () => {
        shown = await page.evaluate(readQtyValue);
        return shown !== null && Number(shown) >= 1;
      },
      { timeoutMs: 15000, intervalMs: 300 },
    );
  }
  for (let attempt = 0; attempt < quantity + 5 && shown !== String(quantity); attempt++) {
    if (shown !== null && Number(shown) > quantity) break;
    const before = shown;
    const clicked = await page
      .locator('button[aria-label^="Tambah" i]')
      .first()
      .click({ timeout: 3000 })
      .then(() => true)
      .catch(() => false);
    if (!clicked && !(await page.evaluate(clickQtyButton, 'tambah'))) break;
    await pollUntil(async () => (shown = await page.evaluate(readQtyValue)) !== before, {
      timeoutMs: 350,
      intervalMs: 50,
    });
  }
  if (shown === null || Number(shown) < 1) {
    throw new ToolError(
      `Could not set the quantity to ${quantity} (the page shows ${shown ?? 'nothing'}). Nothing was added.`,
    );
  }
  // The buy box caps at stock/a purchase limit: whatever it settled on is
  // what gets added, and the caller reports that quantity honestly.
  return Number(shown);
}

/** The variant to add: the one asked for, or the only one a single-SKU listing has. */
export function pickModel(item: PdpItem, modelId?: string): PdpModel | undefined {
  const models = item.models ?? [];
  if (!modelId && models.length > 1) {
    throw new ToolError(
      `This listing has ${models.length} variants. Call get_product_variants and pass the exact \`modelId\`. Nothing was added.`,
    );
  }
  const model = modelId ? models.find((m) => String(m.model_id) === modelId) : models[0];
  if (modelId && !model) {
    throw new ToolError(
      `model_id ${modelId} is not a variant of this listing. Call get_product_variants for valid IDs. Nothing was added.`,
    );
  }
  if (model?.has_stock === false) {
    throw new ToolError(`"${model.name}" is out of stock. Nothing was added.`);
  }
  return model;
}

/**
 * Runs in the page. Whether the buy box confirms this option as selected,
 * shown in its "Terpilih: <label>" summary. Top-level on purpose.
 */
function variantIsSelected(label: string): boolean {
  const text = (document.body?.innerText || '').replace(/\s+/g, ' ');
  return text.includes(`Terpilih: ${label.replace(/\s+/g, ' ').trim()}`);
}

/** Click each option label that selects the model, waiting for Tokopedia to register each one. */
async function selectVariantOptions(page: Page, labels: OptionLabel[]): Promise<void> {
  await waitForButton(page, ADD_TO_CART);
  // The buy box renders before React attaches its handlers; let it settle.
  await page.waitForTimeout(1500);
  for (const { label, optional } of labels) {
    if (!(await waitForButton(page, exactly(label), 15000))) {
      // No rendered button: fine for a single-option tier, fatal otherwise.
      if (optional) continue;
      throw new ToolError(`Could not select the "${label}" option on the page. Nothing was added.`);
    }
    const clicked = await page
      .locator(`button:text-is("${label.replace(/"/g, '\\"')}")`)
      .first()
      .click({ timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    if (!clicked) {
      if (optional) continue;
      throw new ToolError(`Could not select the "${label}" option on the page. Nothing was added.`);
    }
    const registered = await pollUntil(async () => page.evaluate(variantIsSelected, label), {
      timeoutMs: 8000,
      intervalMs: 250,
    });
    if (!registered) {
      if (optional) continue;
      throw new ToolError(`Tokopedia did not register the "${label}" option. Nothing was added.`);
    }
  }
  // Picking a variant re-renders the buy box; let that finish first.
  if (labels.length) await page.waitForTimeout(1500);
}

/**
 * Add one product to the cart through the product page's own buy box: one page
 * load, then select the variant, set the quantity and click "Add to Cart", and
 * only that; the solid "Buy Now" button, which heads into checkout, is never a
 * fallback.
 */
export async function addToCart(productUrl: string, modelId: string | undefined, quantity: number) {
  return verdanzeCaptureAll(productUrl, {
    apiMatches: ['graphql/'],
    interact: async (page, got) => {
      const blocks = await collectPdpBlocks(page, got);
      const data = assemblePdp(blocks);
      const item = data.data?.item;
      if (!item) throw new ToolError('Could not read product data. Nothing was added.');

      let model: PdpModel | undefined;
      try {
        model = pickModel(item, modelId);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!/has \d+ variants|is not a variant|out of stock/.test(msg)) throw e;
        const variantsText = (item.models ?? [])
          .map(
            (m) =>
              `- ${m.name} (model_id ${m.model_id}) ${formatPrice(m.price, item.currency || CURRENCY)} ${m.has_stock === false ? '— out of stock' : '— in stock'}`,
          )
          .join('\n');
        return {
          text:
            `ℹ️ Nothing was added: ${msg}\n` +
            `📦 ${item.title ?? 'Item'}\n` +
            (variantsText ? `Variants:\n${variantsText}\n` : '') +
            `Call add_to_cart again with the exact modelId.\n🔗 ${productUrl}`,
          data: {
            shopId: String(item.shop_id),
            itemId: String(item.item_id),
            url: productUrl,
            title: item.title ?? '',
            variant: null,
            quantity: 0,
            unitPrice: null,
            lineTotal: null,
            currency: item.currency || CURRENCY,
            modelId: modelId ?? null,
            recordedModelId: null,
          },
        };
      }
      const labels = model ? modelOptionLabels(item, model) : [];
      if (labels === null) {
        throw new ToolError("Could not map this variant to the page's options. Nothing was added.");
      }

      await selectVariantOptions(page, labels);
      const achieved = await setQuantity(page, quantity);

      // One attempt only: a second click could add the item twice.
      const added = await clickForResponse(page, ADD_TO_CART, 'graphql/', 15000, 1);
      if (added === undefined) {
        throw new ToolError('Could not find an enabled "Add to Cart" button. Nothing was added.');
      }
      if (!added) throw new ToolError('Tokopedia did not confirm the cart update.');
      const raw = await added.json().catch(() => null);
      await checkVerdanzeJson(raw, 'cart/add');
      const sentBody = added.request().postData();
      const price = model?.price ?? data.data?.product_price?.price?.single_value;
      return {
        text: formatAdded(data.data, model, achieved, productUrl, sentBody),
        data: {
          shopId: String(item.shop_id),
          itemId: String(item.item_id),
          url: productUrl,
          title: item.title ?? '',
          variant: model?.name ?? null,
          quantity: achieved,
          unitPrice: price !== undefined ? amount(price) : null,
          lineTotal: price !== undefined ? amount(price * achieved) : null,
          currency: item.currency || CURRENCY,
          modelId: model ? String(model.model_id) : null,
          recordedModelId:
            model && sentBody?.includes(String(model.model_id)) ? String(model.model_id) : null,
        },
      };
    },
  });
}
