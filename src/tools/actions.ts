/**
 * Account actions: like a product, follow a shop, claim a shop voucher.
 *
 * Each one reads the current state first and only clicks when a change is
 * needed, so repeating a call is harmless. Every click is Tokopedia’s own
 * button; the tool then waits for confirmation and re-reads state where
 * the page provides it.
 */
import { z } from 'zod';
import {
  gqlEntry,
  verdanzeCaptureAll,
  verdanzeUrl,
} from '../api/client.js';
import { clickButton, clickTextElement, exactly } from '../browser/buttons.js';
import { loadPageCache } from '../api/pageCache.js';
import { waitForCollected } from '../browser/capture.js';
import type { Page } from 'playwright-core';
import type { CollectedResponse } from '../browser/capture.js';
import { ToolError } from '../utils/errors.js';
import { amount } from '../utils/format.js';
import { fuzzyMatch, numericId, productArgs, defineTool, resolveShopDomain } from './shared.js';
import { voucherBenefit } from './account/vouchers.js';
import { WRITE, succeeded } from './actions/toggle.js';
import { formatShopVouchers, shopVouchersFrom } from './actions/shop-vouchers.js';
import { resolvePdpUrl } from './product.js';
import { shopInfoFromCache } from './shop.js';

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Runs in the page. Clicks the first button/link whose label contains
 * `pattern` (case-insensitive). Label wording varies by locale and A/B
 * treatment, so write toggles try this broader match before giving up.
 * Top-level on purpose, same serialization rule.
 */
function clickButtonContaining(pattern: string): boolean {
  const re = new RegExp(pattern, 'i');
  const el = Array.from(document.querySelectorAll('button, [role="button"], a')).find(
    (b) =>
      re.test(b.getAttribute('aria-label') ?? '') || re.test((b.textContent ?? '').trim()),
  ) as HTMLElement | undefined;
  if (!el || (el as HTMLButtonElement).disabled) return false;
  el.click();
  return true;
}

function readWishlistState(got: CollectedResponse[]): boolean | undefined {
  const hits = got.filter((c) => c.url.includes('ProductWishlistQuery'));
  const last = hits.at(-1);
  if (!last) return undefined;
  const v = gqlEntry<any>(last.json)?.data?.ProductWishlistQuery;
  return typeof v === 'boolean' ? v : undefined;
}

async function waitWishlistState(
  _page: Page,
  got: CollectedResponse[],
  timeoutMs = 20000,
): Promise<boolean | undefined> {
  await waitForCollected(got, () => readWishlistState(got) !== undefined, timeoutMs).catch(() => false);
  return readWishlistState(got);
}

export function registerActionTools(): void {
  defineTool(
    'like_product',
    {
      description:
        'Like (favourite) or unlike a product by clicking the wishlist ' +
        'button on its page. Does nothing if the product is already in the requested state.',
      inputSchema: {
        ...productArgs,
        like: z.boolean().default(true).describe('true to like, false to unlike (default: true)'),
      },
      outputSchema: {
        product: z.object({ shopId: z.string(), itemId: z.string(), url: z.string() }),
        liked: z.boolean(),
        changed: z.boolean(),
      },
      annotations: WRITE,
    },
    async ({ like, ...product }) => {
      const ids = { shopId: product.shopId ?? '', itemId: product.itemId ?? '' };
      const url = resolvePdpUrl(product);
      const { changed } = await verdanzeCaptureAll(url, {
        apiMatches: ['graphql/'],
        interact: async (page, got) => {
          const before = await waitWishlistState(page, got);
          if (before === undefined) {
            throw new ToolError('Could not read the product page. Nothing was changed.');
          }
          if (before === like) return { changed: false };
          const countBefore = got.length;
          const clickedLike =
            (await clickButton(page, 'wishlist')) ||
            (await page.evaluate(clickButtonContaining, 'wishlist|favorit|heart').catch(() => false));
          if (!clickedLike) {
            throw new ToolError('Could not find the wishlist button. Nothing was changed.');
          }
          await page.waitForTimeout(2000);
          // Adding opens a collection sheet; its confirm button closes the
          // flow. Click it when present, ignore its absence.
          await clickTextElement(page, exactly('Oke')).catch(() => false);
          await page.waitForTimeout(1000);
          await waitForCollected(got, (c) => c.length > countBefore, 12000).catch(() => false);
          const queriesBefore = got.filter((c) => c.url.includes('ProductWishlistQuery')).length;
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
          await waitForCollected(
            got,
            (c) => c.filter((x) => x.url.includes('ProductWishlistQuery')).length > queriesBefore,
            20000,
          ).catch(() => false);
          const after = readWishlistState(got);
          if (after !== like) {
            throw new ToolError(
              `Tokopedia did not confirm the ${like ? 'like' : 'unlike'}.`,
            );
          }
          return { changed: true };
        },
      });
      const link = `🔗 ${url}`;
      return {
        text: changed
          ? `${like ? '❤️ Liked' : '🤍 Unliked'} the product.\n${link}`
          : `ℹ️ Already ${like ? 'liked' : 'not liked'}. Nothing was changed.\n${link}`,
        data: {
          product: { shopId: ids.shopId, itemId: ids.itemId, url },
          liked: like,
          changed,
        },
      };
    },
  );

  defineTool(
    'follow_shop',
    {
      description:
        'Follow or unfollow a shop by clicking the Follow button on its ' +
        'page. Does nothing if the shop is already in the requested state.',
      inputSchema: {
        shopId: numericId('Numeric shop ID (from search_products or search_shops)'),
        follow: z
          .boolean()
          .default(true)
          .describe('true to follow, false to unfollow (default: true)'),
      },
      outputSchema: {
        shop: z.object({ shopId: z.string(), name: z.string(), url: z.string() }),
        following: z.boolean(),
        changed: z.boolean(),
      },
      annotations: WRITE,
    },
    async ({ shopId, follow }) => {
      const domain = resolveShopDomain(shopId);
      const shopUrl = verdanzeUrl(`/${domain}`);
      const readState = async (page: Page): Promise<{ following: boolean; name: string }> => {
        let cacheObj = await loadPageCache(page).catch(() => null);
        for (let attempt = 0; attempt < 12 && !(cacheObj && shopInfoFromCache(cacheObj)); attempt++) {
          await page.waitForTimeout(1000);
          cacheObj = await loadPageCache(page).catch(() => cacheObj);
        }
        const result = cacheObj ? shopInfoFromCache(cacheObj) : null;
        const favorite = (result as any)?.favoriteData;
        if (!favorite) throw new ToolError('Could not read the shop page. Nothing was changed.');
        return {
          following: favorite.alreadyFavorited === true || num(favorite.alreadyFavorited) === 1,
          name: String(result?.shopCore?.name ?? '') || `shop ${shopId}`,
        };
      };
      const { changed, name } = await verdanzeCaptureAll(shopUrl, {
        apiMatches: ['graphql/'],
        interact: async (page, got) => {
          const before = await readState(page);
          if (before.following === follow) return { changed: false, name: before.name };
          const countBefore = got.length;
          const pattern = follow ? 'follow' : 'mengikuti|following';
          const clickedByLocator = await page
            .locator(`button:text-is("${follow ? 'Follow' : 'Mengikuti'}")`)
            .first()
            .click({ timeout: 5000 })
            .then(() => true)
            .catch(() => false);
          const clickedFollow =
            clickedByLocator ||
            (await clickTextElement(page, pattern).catch(() => false)) ||
            (await page
              .evaluate(clickButtonContaining, follow ? 'follow|ikuti' : 'mengikuti|following|ikuti')
              .catch(() => false));
          if (!clickedFollow) {
            throw new ToolError('Could not find the Follow button. Nothing was changed.');
          }
          await waitForCollected(got, (c) => c.length > countBefore, 12000).catch(() => false);
          await page.goto(shopUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
          const after = await readState(page);
          if (after.following !== follow) {
            throw new ToolError(`Tokopedia did not confirm the ${follow ? 'follow' : 'unfollow'}.`);
          }
          return { changed: true, name: after.name };
        },
      });
      return {
        text: changed
          ? `${follow ? '➕ Now following' : '➖ Unfollowed'} ${name}.\n🔗 ${shopUrl}`
          : `ℹ️ Already ${follow ? 'following' : 'not following'} ${name}. Nothing was changed.`,
        data: {
          shop: { shopId, name, url: shopUrl },
          following: follow,
          changed,
        },
      };
    },
  );

  defineTool(
    'get_shop_vouchers',
    {
      description:
        'The vouchers a shop is currently giving away: benefit, minimum spend, expiry, ' +
        'code, and whether you have already claimed each one. Claim one with claim_shop_voucher.',
      inputSchema: { shopId: numericId('Numeric shop ID (from search_products or search_shops)') },
      outputSchema: {
        shopId: z.string(),
        vouchers: z.array(
          z.object({
            code: z.string(),
            benefit: z.string(),
            minSpend: z.number().nullable(),
            expiresAt: z.string().nullable(),
            percentUsed: z.number().nullable(),
            claimed: z.boolean(),
          }),
        ),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ shopId }) => {
      const domain = resolveShopDomain(shopId);
      const vouchers = await verdanzeCaptureAll(verdanzeUrl(`/${domain}`), {
        apiMatches: ['VoucherListQuery'],
        interact: async (page, got) => {
          await clickTextElement(page, exactly('Produk')).catch(() => false);
          await waitForCollected(got, (c) => c.some((x) => x.url.includes('VoucherListQuery')), 20000).catch(() => false);
          return shopVouchersFrom(got);
        },
      });
      return {
        text: formatShopVouchers(shopId, vouchers, domain),
        data: {
          shopId,
          vouchers: vouchers.map((v) => ({
            code: v.voucher_code,
            benefit: voucherBenefit(v),
            minSpend: amount(v.min_spend),
            expiresAt: v.end_time ? new Date(v.end_time * 1000).toISOString() : null,
            percentUsed: v.percentage_used ?? null,
            claimed: Boolean(v.is_claimed_before),
          })),
        },
      };
    },
  );

  defineTool(
    'claim_shop_voucher',
    {
      description:
        "Claim (save) one of a shop's vouchers into your voucher " +
        'wallet by clicking the Claim button on the shop page. Get the code from get_shop_vouchers. ' +
        'A claim cannot be undone.',
      inputSchema: {
        shopId: numericId('Numeric shop ID (from search_products or search_shops)'),
        voucherCode: z.string().min(1).describe('Voucher code from get_shop_vouchers'),
      },
      outputSchema: {
        shopId: z.string(),
        code: z.string(),
        benefit: z.string(),
        status: z.enum(['claimed', 'already_claimed', 'not_claimable', 'saved_wrong_code', 'not_found']),
        savedCode: z.string().nullable(),
        url: z.string(),
      },
      annotations: WRITE,
    },
    async ({ shopId, voucherCode }) => {
      const domain = resolveShopDomain(shopId);
      const shopUrl = verdanzeUrl(`/${domain}`);
      return verdanzeCaptureAll(shopUrl, {
        apiMatches: ['graphql/'],
        interact: async (page, got) => {
          await clickTextElement(page, exactly('Produk')).catch(() => false);
          await waitForCollected(got, (c) => c.some((x) => x.url.includes('VoucherListQuery')), 20000).catch(() => false);
          const vouchers = shopVouchersFrom(got);
          const index = vouchers.findIndex((v) => v.voucher_code === voucherCode);
          if (index < 0) {
            const close = fuzzyMatch(voucherCode, vouchers.map((v) => v.voucher_code));
            return {
              text:
                `ℹ️ Shop ${shopId} has no voucher \`${voucherCode}\` right now. Nothing was claimed. ` +
                `Available codes: ${vouchers.map((v) => v.voucher_code).join(', ') || 'none'}.` +
                (close ? ` Closest match: ${close}.` : ''),
              data: {
                shopId,
                code: voucherCode,
                benefit: '',
                status: 'not_found' as const,
                savedCode: null,
                url: shopUrl,
              },
            };
          }
          const target = vouchers[index];
          const base = {
            shopId,
            code: voucherCode,
            benefit: voucherBenefit(target),
            url: shopUrl,
          };
          if (target.is_claimed_before) {
            return {
              text: `ℹ️ You already claimed \`${voucherCode}\`. Nothing was changed.`,
              data: { ...base, status: 'already_claimed' as const, savedCode: null },
            };
          }
          await page.waitForTimeout(1500);
          const clicked = await page.evaluate(
            ({ index, total }) => {
              const btns = Array.from(document.querySelectorAll('button')).filter((b) =>
                /^(klaim|claim|pakai|gunakan|use)$/i.test((b.textContent || '').trim()),
              );
              if (btns.length !== total) return `mismatch:${btns.length}`;
              const b = btns[index];
              if (!/klaim|claim/i.test((b.textContent || '').trim())) return 'not-claimable';
              b.click();
              return 'ok';
            },
            { index, total: vouchers.length },
          );
          if (clicked === 'not-claimable') {
            return {
              text: `ℹ️ \`${voucherCode}\` is not claimable (already claimed or fully used). Nothing was changed.`,
              data: { ...base, status: 'not_claimable' as const, savedCode: null },
            };
          }
          if (clicked !== 'ok') {
            throw new ToolError(
              `The page's voucher buttons didn't line up with the shop's voucher list (${clicked}), so nothing was clicked.`,
            );
          }
          const before = got.length;
          await waitForCollected(got, (c) => c.length > before, 12000).catch(() => false);
          const responses = got.slice(before);
          const codes = vouchers.map((v) => v.voucher_code);
          let savedCode: string | null = null;
          for (const r of responses) {
            const text = JSON.stringify(r.json);
            for (const code of codes) {
              if (text.includes(code)) savedCode = code;
            }
          }
          if (savedCode && savedCode !== voucherCode) {
            return {
              text: `⚠️ Tokopedia saved \`${savedCode}\`, not \`${voucherCode}\`. Check your voucher wallet.`,
              data: { ...base, status: 'saved_wrong_code' as const, savedCode },
            };
          }
          const confirmed = responses.some((r) => succeeded(r));
          if (!confirmed && !savedCode) {
            throw new ToolError(`Tokopedia did not confirm claiming \`${voucherCode}\`.`);
          }
          return {
            text: `🎟 Claimed \`${voucherCode}\` (${voucherBenefit(target)}) into your voucher wallet.\n🔗 ${shopUrl}`,
            data: { ...base, status: 'claimed' as const, savedCode: savedCode ?? voucherCode },
          };
        },
      });
    },
  );
}
