import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { clickFilter } from '../../src/tools/reviews.js';
import { formatReview, starBreakdown } from '../../src/tools/reviews/format.js';
import { FakeEl } from '../helpers/fake-dom.js';
import { fakeRating } from '../helpers/fixtures.js';

test('starBreakdown: lists 5★ first from Tokopedia’s 1★..5★ array', () => {
  assert.equal(
    starBreakdown({ rating_total: 10, rating_count: [1, 2, 3, 4, 1000] }),
    '5★ 1.000 (99%) · 4★ 4 (0.4%) · 3★ 3 (0.3%) · 2★ 2 (0.2%) · 1★ 1 (0.1%)',
  );
});

test('formatReview: stars, author, date, variant, media and likes', () => {
  const [head, body] = formatReview(fakeRating(), 7).split('\n');
  assert.equal(head, '7. ★★★★☆ | buyer1 | 2026-02-25 | variant: Red,M | 📷 2 | 🎥 1 | 👍 3');
  assert.equal(body, '   Bagus sekali');
});

test('formatReview: hides the name of anonymous reviewers', () => {
  assert.ok(formatReview(fakeRating({ anonymous: true }), 1).includes('| Anonymous |'));
});

test('formatReview: includes the seller reply and marks empty comments', () => {
  const out = formatReview(
    fakeRating({ comment: '', ItemRatingReply: { comment: 'Terima kasih!' } }),
    1,
  );
  assert.ok(out.includes('(no written comment)'));
  assert.ok(out.includes('↳ Seller: Terima kasih!'));
});

test('starBreakdown: zero total carries no percentages', () => {
  assert.equal(
    starBreakdown({ rating_total: 0, rating_count: [0, 0, 0, 0, 0] }),
    '5★ 0 · 4★ 0 · 3★ 0 · 2★ 0 · 1★ 0',
  );
});

test('formatReview: no media and no likes leaves those segments out', () => {
  const [head] = formatReview(fakeRating({ images: [], videos: [], like_count: 0 }), 3).split('\n');
  assert.ok(!head.includes('📷'));
  assert.ok(!head.includes('🎥'));
  assert.ok(!head.includes('👍'));
});

test('clickFilter over a fake DOM: star and media chips in storefront words', async () => {
  const chip5 = new FakeEl('button', {}, ['5 Bintang (41,7rb)']);
  const chipMedia = new FakeEl('button', {}, ['Dengan Media']);
  const body = new FakeEl('body', {}, [chip5, chipMedia]);
  (globalThis as { document?: unknown }).document = body;
  const page = { evaluate: async (fn: (arg: never) => unknown, arg: never) => fn(arg) } as unknown as Page;
  try {
    assert.equal(await clickFilter(page, '5'), true);
    assert.equal(chip5.clicks, 1);
    assert.equal(await clickFilter(page, 'with_media'), true);
    assert.equal(chipMedia.clicks, 1);
    assert.equal(await clickFilter(page, '3'), false);
  } finally {
    delete (globalThis as { document?: unknown }).document;
  }
});
