import { formatCount, formatPrice, truncate } from '../../utils/format.js';
import { CONDITION_LABEL } from './summary.js';
import type { ProductSummary } from './summary.js';

export function formatComparison(products: ProductSummary[]): string {
  const money = (p: ProductSummary, n: number | null): string =>
    n === null ? 'n/a' : formatPrice(n * 100000, p.currency);
  const rows: Array<[string, (p: ProductSummary) => string]> = [
    ['Product', (p) => truncate(p.title, 60).replaceAll('|', '/')],
    ['Price', (p) => money(p, p.price) + (p.priceMax === null ? '' : ` to ${money(p, p.priceMax)}`)],
    ['With shop voucher', (p) => money(p, p.priceWithVoucher)],
    [
      'Discount',
      (p) =>
        p.discountPercent === null
          ? 'n/a'
          : `-${p.discountPercent}% (was ${money(p, p.priceBeforeDiscount)})`,
    ],
    ['Brand', (p) => p.brand ?? 'n/a'],
    ['Condition', (p) => CONDITION_LABEL[p.condition]],
    ['Variants', (p) => (p.variantCount > 0 ? String(p.variantCount) : 'n/a')],
    [
      'Rating',
      (p) =>
        p.rating === null
          ? 'n/a'
          : `⭐ ${p.rating.toFixed(2)}${p.ratingCount ? ` (${formatCount(p.ratingCount)})` : ''}`,
    ],
    ['Sold', (p) => p.sold ?? 'n/a'],
    ['Stock', (p) => (p.stock === null ? 'n/a' : formatCount(p.stock))],
    [
      'Shop',
      (p) =>
        (p.shopName ?? 'n/a').replaceAll('|', '/') +
        (p.officialShop ? ' [Official Store]' : '') +
        (p.shopRating === null ? '' : ` ⭐ ${p.shopRating.toFixed(1)}`),
    ],
    [
      'Shipping',
      (p) =>
        [
          p.freeShipping
            ? 'free shipping'
            : p.shippingFee === null
              ? ''
              : `from ${money(p, p.shippingFee)}`,
          p.shipsFrom ? `ships from ${p.shipsFrom}` : '',
        ]
          .filter(Boolean)
          .join(', ') || 'n/a',
    ],
    ['Link', (p) => p.url],
  ];
  // The lowest price a buyer can actually reach, voucher included.
  const best = (p: ProductSummary): number => p.priceWithVoucher ?? p.price;
  const cheapest = products.reduce((a, b) => (best(b) < best(a) ? b : a));
  return [
    `⚖️ **Comparing ${products.length} products**`,
    '',
    `| | ${products.map((_, i) => `#${i + 1}`).join(' | ')} |`,
    `|---|${products.map(() => '---').join('|')}|`,
    ...rows
      .map(([label, cell]) => [label, products.map(cell)] as const)
      .filter(([, cells]) => cells.some((c) => c !== 'n/a'))
      .map(([label, cells]) => `| ${label} | ${cells.join(' | ')} |`),
    '',
    `💰 Lowest price: #${products.indexOf(cheapest) + 1} at ${money(cheapest, best(cheapest))}` +
      (cheapest.priceWithVoucher === null ? '' : ' with its shop voucher') +
      '. Shipping is not included.',
  ].join('\n');
}
