import type { Page } from 'playwright-core';
import { z } from 'zod';
import {
  VerdanzeAPIError,
  checkVerdanzeJson,
  collectedJson,
  gqlEntry,
  verdanzeCaptureAll,
} from '../api/client.js';
import { waitForCollected } from '../browser/capture.js';
import { clickButton } from '../browser/buttons.js';
import { loadPageCache } from '../api/pageCache.js';
import { findBasicInfo, pageMeta } from '../api/productPage.js';
import { cached } from '../utils/cache.js';
import { formatCount } from '../utils/format.js';
import {
  REVIEW_FILTERS,
  REVIEWS_PER_PAGE,
  formatReview,
  starBreakdown,
} from './reviews/format.js';
import type { ReviewFilter } from './reviews/format.js';
import { resolvePdpUrl, searchCandidatesText } from './product.js';
import { ToolError } from '../utils/errors.js';
import { READ_ONLY, productArgs, defineTool } from './shared.js';
import type { Rating, RatingSummary, TokopediaReviewListPayload } from '../api/types/reviews.js';

const REVIEWS_API = 'productReviewList';
const RATING_API = 'productRatingAndTopics';
const LIST_OP = 'productrevGetProductReviewList';

const isReviews = (c: { url: string }): boolean => c.url.includes(REVIEWS_API);

/**
 * Click one review filter chip in the page. Star filters match the leading
 * digit; the content filters match keywords in the storefront languages.
 * Top-level on purpose: Playwright serializes this function into the page.
 */
function clickReviewChip(filter: string): boolean {
  const els = Array.from(document.querySelectorAll('button, [role="button"], div, span'));
  const labelled = els.map((c) => ({ c, t: (c.textContent || '').trim().toLowerCase() }));
  let hit: { c: Element; t: string } | undefined;
  if (/^[1-5]$/.test(filter)) {
    hit = labelled.find(
      (x) => x.t.startsWith(`${filter} `) || x.t === filter || x.t.startsWith(`${filter}★`) || x.t.startsWith(`${filter} bintang`),
    );
  } else if (filter === 'with_comments') {
    hit = labelled.find((x) => /comment|komentar|ulasan|dengan teks|ulasan pembeli/i.test(x.t) && x.t.length < 60);
  } else if (filter === 'with_media') {
    hit = labelled.find((x) => /media|foto|gambar|video/i.test(x.t) && x.t.length < 60);
  }
  const chip = hit?.c as HTMLElement | undefined;
  if (!chip) return false;
  chip.click();
  return true;
}

export async function clickFilter(page: Page, filter: ReviewFilter): Promise<boolean> {
  return page.evaluate(clickReviewChip, filter);
}

export function registerReviewTools(): void {
  defineTool(
    'get_product_reviews',
    {
      description:
        'Read buyer reviews of a Tokopedia product: the rating summary (reviews per star, and how many have comments ' +
        `or media) and a page of reviews, each with stars, the variant bought, the comment, and ` +
        'any seller reply. Filter by star rating, or to reviews with comments or with media. Slower than ' +
        "get_product_detail, because it scrolls to the reviews and clicks through Tokopedia's review pages. " +
        'Pass the product URL from search_products. The result ends with a next-page hint when more reviews exist.',
      inputSchema: {
        ...productArgs,
        filter: z
          .enum(REVIEW_FILTERS)
          .default('all')
          .describe(
            '"all", a star rating "1"-"5", "with_comments", or "with_media" (default: all)',
          ),
        page: z
          .number()
          .int()
          .min(1)
          .default(1)
          .describe(`Review page (default: 1)`),
      },
      outputSchema: {
        product: z.object({
          itemId: z.string(),
          url: z.string(),
          title: z.string().nullable(),
        }),
        filter: z.string(),
        page: z.number(),
        reachedPage: z.number(),
        summary: z
          .object({
            total: z.number(),
            byStar: z.array(
              z.object({ star: z.number(), count: z.number(), percent: z.number() }),
            ),
            withComments: z.number().nullable(),
            withMedia: z.number().nullable(),
          })
          .nullable(),
        reviews: z.array(
          z.object({
            index: z.number(),
            stars: z.number(),
            author: z.string(),
            date: z.string(),
            variant: z.string().nullable(),
            comment: z.string(),
            sellerReply: z.string().nullable(),
            likes: z.number(),
            images: z.array(z.string()),
            videos: z.array(z.unknown()),
          }),
        ),
      },
      annotations: READ_ONLY,
    },
    async ({ filter, page: wantedPage, ...product }) => {
      const url = resolvePdpUrl(product);
      try {
        return await cached(['reviews', url, filter, wantedPage], async () => {
        const loaded = await verdanzeCaptureAll(url, {
          apiMatches: [REVIEWS_API, RATING_API],
          until: { done: (c) => c.some(isReviews), timeoutMs: 30000, scrollPx: 800 },
          interact: async (p, got) => {
            const count = (): number => got.filter(isReviews).length;
            const notes: string[] = [];
            if (!count()) {
              // Lazy reviews sometimes need more scrolling than the
              // capture window gave them; try harder before settling.
              for (let attempt = 0; attempt < 4 && !count(); attempt++) {
                await p.mouse.wheel(0, 1200).catch(() => {});
                await p.waitForTimeout(2000);
              }
            }
            if (!count()) {
              // The product page itself loaded but no reviews ever fired:
              // this product most likely has none (or they would not load).
              // Answer empty with the rating summary when we have it,
              // instead of failing the call.
              const cacheObj = await loadPageCache(p).catch(() => null);
              const rating = gqlEntry<any>(
                (await collectedJson<unknown>(got, RATING_API, { timeoutMs: 3000 }).catch(() => undefined)) ?? {},
              );
              const meta = await pageMeta(p).catch(() => ({} as Record<string, string | undefined>));
              const pageLoaded =
                (cacheObj && findBasicInfo(cacheObj)) ||
                Boolean(meta['og:title']) ||
                Boolean(rating?.data?.productrevGetProductRatingAndTopics?.rating);
              if (pageLoaded) {
                notes.push('No reviews were loaded for this product (it may have none).');
                const rawTitle = (meta['og:title'] ?? '').replace(/\s*\|\s*Tokopedia\s*$/i, '').trim();
                return { last: undefined, rating, title: rawTitle || undefined, reachedPage: 1, notes };
              }
              throw new VerdanzeAPIError(
                'Reviews never loaded on the product page. Check the URL, or retry. Tokopedia loads reviews only as the page scrolls.',
              );
            }

            if (filter !== 'all') {
              const before = count();
              const applied =
                (await clickFilter(p, filter)) &&
                (await waitForCollected(got, () => count() > before, 12000));
              if (!applied) {
                notes.push(
                  `The "${filter}" review filter was not available on this product (there may be no such reviews); showing unfiltered reviews.`,
                );
              }
            }

            let reachedPage = 1;
            for (let n = 2; n <= wantedPage; n++) {
              const before = count();
              if (!(await clickButton(p, 'berikutnya|next'))) break;
              if (!(await waitForCollected(got, () => count() > before, 12000))) break;
              reachedPage = n;
            }

            const lastRaw = got.filter(isReviews).at(-1)?.json;
            await checkVerdanzeJson(lastRaw, REVIEWS_API);
            const last = gqlEntry<TokopediaReviewListPayload>(lastRaw);
            const rating = gqlEntry<any>(
              (await collectedJson<unknown>(got, RATING_API, { timeoutMs: 5000 }).catch(() => undefined)) ?? {},
            );
            const cacheObj = await loadPageCache(p).catch(() => null);
            const meta = await pageMeta(p).catch(() => ({} as Record<string, string | undefined>));
            const bi = cacheObj ? findBasicInfo(cacheObj) : null;
            const rawTitle = meta['og:title'] ?? '';
            const shopName = bi ? String((bi.data as Record<string, unknown>).shopName ?? '') : '';
            let title = rawTitle.replace(/\s*\|\s*Tokopedia\s*$/i, '').trim();
            if (shopName && title.endsWith(` di ${shopName}`)) title = title.slice(0, -` di ${shopName}`.length).trim();
            return { last, rating, title: title || undefined, reachedPage, notes };
          },
        });

        const listRaw = loaded.last?.data?.[LIST_OP]?.list ?? [];
        const ratingData = loaded.rating?.data?.productrevGetProductRatingAndTopics?.rating;
        const ratings: Rating[] = listRaw.map((r) => ({
          rating_star: r.productRating ?? 0,
          comment: r.message ?? null,
          author_username: r.user?.fullName ?? null,
          anonymous: r.isAnonymous ?? false,
          ctime: Number(r.reviewCreateTime ?? 0) || 0,
          like_count: r.likeDislike?.totalLike ?? null,
          images: (r.imageAttachments ?? []).map((a) => a.imageUrl ?? '').filter(Boolean),
          videos: (r.videoAttachments ?? []).map((a) => a.videoUrl).filter(Boolean),
          product_items: r.variantName ? [{ model_name: r.variantName }] : null,
          ItemRatingReply: r.reviewResponse?.message ? { comment: r.reviewResponse.message } : null,
        }));
        const ratingCount = [0, 0, 0, 0, 0];
        for (const d of ratingData?.detail ?? []) {
          const star = Number(d.rate);
          if (star >= 1 && star <= 5) ratingCount[star - 1] = Number(d.totalReviews ?? 0);
        }
        const summary: RatingSummary | null = ratingData
          ? {
              rating_total: Number(ratingData.totalRating ?? 0),
              rating_count: ratingCount,
              rcount_with_context: (ratingData as any).totalRatingWithText ?? undefined,
              rcount_with_media: ratingData.totalRatingWithImage,
            }
          : null;
        const hasNext = loaded.last?.data?.[LIST_OP]?.hasNext;
        const title = loaded.title;
        const reviewData = ratings.map((r, i) => ({
          index: (loaded.reachedPage - 1) * REVIEWS_PER_PAGE + i + 1,
          stars: r.rating_star,
          author: r.anonymous || !r.author_username ? 'Anonymous' : r.author_username,
          date: r.ctime ? new Date(r.ctime * 1000).toISOString().slice(0, 10) : '',
          variant: r.product_items?.[0]?.model_name ?? null,
          comment: (r.comment ?? '').replace(/\s+/g, ' ').trim(),
          sellerReply: r.ItemRatingReply?.comment?.replace(/\s+/g, ' ').trim() || null,
          likes: r.like_count ?? 0,
          images: r.images ?? [],
          videos: r.videos ?? [],
        }));
        const byStarTotal = ratingCount.reduce((a, n) => a + (n || 0), 0);
        const summaryData = summary
          ? {
              total: summary.rating_total,
              byStar: [5, 4, 3, 2, 1].map((star) => {
                const count = ratingCount[star - 1] ?? 0;
                return {
                  star,
                  count,
                  percent: byStarTotal > 0 ? Number(((count / byStarTotal) * 100).toFixed(1)) : 0,
                };
              }),
              withComments: summary.rcount_with_context ?? null,
              withMedia: summary.rcount_with_media ?? null,
            }
          : null;
        const lines: string[] = [
          ...(loaded.notes ?? []).map((n) => `ℹ️ ${n}`),
          `💬 **Reviews** for ${title ? `"${title}"` : `product \`${product.itemId ?? url}\``}`,
        ];
        if (summary) {
          lines.push(`📊 ${formatCount(summary.rating_total)} ratings | ${starBreakdown(summary)}`);
          const extras = [
            summary.rcount_with_context !== undefined
              ? `${formatCount(summary.rcount_with_context)} with comments`
              : '',
            summary.rcount_with_media !== undefined
              ? `${formatCount(summary.rcount_with_media)} with media`
              : '',
          ].filter(Boolean);
          if (extras.length) lines.push(`   ${extras.join(' | ')}`);
        }
        lines.push(`🔎 Filter: ${filter} | Page ${loaded.reachedPage}`, '');

        if (ratings.length === 0) {
          lines.push('No reviews match this filter.');
        } else {
          ratings.forEach((r, i) => {
            lines.push(formatReview(r, (loaded.reachedPage - 1) * REVIEWS_PER_PAGE + i + 1));
            if (i < ratings.length - 1) lines.push('');
          });
        }

        if (loaded.reachedPage < wantedPage) {
          lines.push(
            '',
            `⚠️ Only reached page ${loaded.reachedPage} of the ${wantedPage} requested. There are no more reviews.`,
          );
        } else if (hasNext === true) {
          lines.push('', `📄 Use page=${wantedPage + 1} for more.`);
        }
        lines.push('', `🔗 ${url}`);

        return {
          text: lines.join('\n'),
          data: {
            product: {
              itemId: product.itemId ?? '',
              url,
              title: title ?? null,
            },
            filter,
            page: wantedPage,
            reachedPage: loaded.reachedPage,
            summary: summaryData,
            reviews: reviewData,
          },
          };
        });
      } catch (e) {
        if (e instanceof VerdanzeAPIError && /Reviews never loaded/.test(e.message)) {
          const candidates = await searchCandidatesText(url);
          throw new ToolError(`${e.message}${candidates}`);
        }
        throw e;
      }
    },
  );
}
