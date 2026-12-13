import { LOCALE, TIMEZONE } from '../browser/config.js';

// Prices travel as the real amount × 100000 (the scale the shared formatters
// expect), with no currency symbol and no indication of how many decimals a
// currency actually uses. Both the search and product tools render prices, so
// the table lives here rather than being duplicated.

interface CurrencyFormat {
  symbol: string;
  locale: string;
  decimals: number;
  /** Fewer decimals allowed when the amount is whole (฿199, not ฿199.00). */
  minDecimals?: number;
}

const CURRENCY_FORMATS: Record<string, CurrencyFormat> = {
  IDR: { symbol: 'Rp', locale: 'id-ID', decimals: 0 },
  MYR: { symbol: 'RM', locale: 'en-MY', decimals: 2 },
  SGD: { symbol: 'S$', locale: 'en-SG', decimals: 2 },
  TWD: { symbol: 'NT$', locale: 'zh-TW', decimals: 0 },
  THB: { symbol: '฿', locale: 'th-TH', decimals: 2, minDecimals: 0 },
  VND: { symbol: '₫', locale: 'vi-VN', decimals: 0 },
  PHP: { symbol: '₱', locale: 'en-PH', decimals: 2, minDecimals: 0 },
  BRL: { symbol: 'R$', locale: 'pt-BR', decimals: 2 },
};

// Tokopedia's payloads are typed by observation, not by contract. Structured
// output is validated against a schema, so a field that arrives as another
// type (a count as a number where it used to be text) would fail the whole
// call. These read a field as the type the schema promises.

export const asText = (v: unknown): string | null =>
  v === null || v === undefined || String(v).trim() === '' || typeof v === 'object'
    ? null
    : String(v);

export function asNumber(v: unknown): number | null {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

/** A raw price × 100000 in whole currency units; null where the payload sends -1 or nothing. */
export function amount(raw: unknown): number | null {
  const n = asNumber(raw);
  return n !== null && n >= 0 ? n / 100000 : null;
}

export function formatPrice(raw: number, currency: string): string {
  const value = raw / 100000;
  const fmt = CURRENCY_FORMATS[currency];
  // Unknown currency: show the code rather than guess at a symbol or precision.
  if (!fmt) return `${currency} ${formatCount(value)}`;
  return `${fmt.symbol}${value.toLocaleString(fmt.locale, {
    minimumFractionDigits: fmt.minDecimals ?? fmt.decimals,
    maximumFractionDigits: fmt.decimals,
  })}`;
}

/** A price, or "min to max" when the listing spans a range (-1 marks "no range"). */
export function formatPriceRange(
  price: number,
  min: number,
  max: number,
  currency: string,
): string {
  return min >= 0 && max >= 0 && min !== max
    ? `${formatPrice(min, currency)} to ${formatPrice(max, currency)}`
    : formatPrice(price, currency);
}

export function formatCount(n: number): string {
  return n.toLocaleString(LOCALE);
}

/** "29 Sep 2026, 18:00" in the storefront's timezone; `withYear: false` drops the year. */
export function formatDateTime(
  unixSeconds: number,
  withYear = true,
  timeZone: string = TIMEZONE,
): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: 'numeric',
    month: 'short',
    year: withYear ? 'numeric' : undefined,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(unixSeconds * 1000));
}

export function truncate(text: string, maxLen = 200): string {
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen).trimEnd() + '…';
}
