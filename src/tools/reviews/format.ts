import type { Rating, RatingSummary } from '../../api/types/reviews.js';
import { formatCount, truncate } from '../../utils/format.js';

/** Tokopedia's desktop product page shows this many reviews per page. */
export const REVIEWS_PER_PAGE = 6;

/** Each page is a click and a round trip; keep the call inside client timeouts. */
export const MAX_PAGE = 10;

export const REVIEW_FILTERS = ['all', '5', '4', '3', '2', '1', 'with_comments', 'with_media'] as const;

export type ReviewFilter = (typeof REVIEW_FILTERS)[number];

/** "1★ 455 · 2★ 366 …" from Tokopedia's 1★..5★ count array. */
export function starBreakdown(summary: RatingSummary): string {
  const total = summary.rating_count.reduce((a, n) => a + (n || 0), 0);
  return [5, 4, 3, 2, 1]
    .map((star) => {
      const count = summary.rating_count[star - 1] ?? 0;
      const pct = total > 0 ? ` (${Number(((count / total) * 100).toFixed(1))}%)` : '';
      return `${star}★ ${formatCount(count)}${pct}`;
    })
    .join(' · ');
}

export function formatReview(r: Rating, index: number): string {
  const stars = '★'.repeat(r.rating_star) + '☆'.repeat(Math.max(0, 5 - r.rating_star));
  const date = new Date(r.ctime * 1000).toISOString().slice(0, 10);
  const author = r.anonymous || !r.author_username ? 'Anonymous' : r.author_username;
  const variant = r.product_items?.[0]?.model_name;
  const meta = [
    `${stars}`,
    author,
    date,
    variant ? `variant: ${variant}` : '',
    r.images?.length ? `📷 ${r.images.length}` : '',
    r.videos?.length ? `🎥 ${r.videos.length}` : '',
    r.like_count ? `👍 ${r.like_count}` : '',
  ].filter(Boolean);

  const lines = [`${index}. ${meta.join(' | ')}`];
  const comment = (r.comment ?? '').replace(/\s+/g, ' ').trim();
  lines.push(`   ${comment ? truncate(comment, 350) : '(no written comment)'}`);
  const reply = r.ItemRatingReply?.comment?.replace(/\s+/g, ' ').trim();
  if (reply) lines.push(`   ↳ Seller: ${truncate(reply, 200)}`);
  return lines.join('\n');
}
