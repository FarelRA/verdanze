import { z } from 'zod';
import {
  VerdanzeAPIError,
  collectedJson,
  gqlEntry,
  verdanzeCaptureAll,
  verdanzeUrl,
} from '../../api/client.js';
import { formatCount, formatDateTime } from '../../utils/format.js';
import { defineTool, ACCOUNT_READ } from '../shared.js';

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** First numeric value found deep under a key matching `keys`. */
function deepFindNumber(value: unknown, keys: RegExp, depth = 0): number | undefined {
  if (!value || typeof value !== 'object' || depth > 7) return undefined;
  if (Array.isArray(value)) {
    for (const v of value) { const r = deepFindNumber(v, keys, depth + 1); if (r !== undefined) return r; }
    return undefined;
  }
  const rec = value as Record<string, unknown>;
  for (const [k, v] of Object.entries(rec)) {
    if (keys.test(k) && typeof v === 'number' && Number.isFinite(v)) return v;
  }
  for (const v of Object.values(rec)) {
    const r = deepFindNumber(v, keys, depth + 1);
    if (r !== undefined) return r;
  }
  return undefined;
}

export function registerGetCoins(): void {
  defineTool(
    'get_coins',
    {
      description:
        'Your Tokopedia balance and your 10 most recent balance transactions.',
      inputSchema: {},
      outputSchema: {
        balance: z.number(),
        transactions: z.array(
          z.object({
            amount: z.number(),
            label: z.string().nullable(),
            date: z.string().nullable(),
          }),
        ),
      },
      annotations: ACCOUNT_READ,
    },
    async () => {
      const { balanceData, historyPayload, fintech } = await verdanzeCaptureAll(verdanzeUrl('/payment/deposit'), {
        apiMatches: ['GetBalance', 'midas', 'GetFintechList'],
        interact: async (_page, got) => {
          const balanceData = await collectedJson<unknown>(got, 'GetBalance', {
            timeoutMs: 30000,
            orThrow: new VerdanzeAPIError('Your balance did not load. Retry in a moment.'),
          }).catch(() => undefined);
          const historyPayload = await collectedJson<unknown>(got, 'midas', {
            timeoutMs: 8000,
          }).catch(() => undefined);
          const fintech = await collectedJson<unknown>(got, 'GetFintechList', { timeoutMs: 3000 }).catch(() => undefined);
          return { balanceData, historyPayload, fintech };
        },
      });
      const balEntry = balanceData ? gqlEntry<any>(balanceData) : undefined;
      const amount = balEntry?.data?.MidasGetAllDepositAmount ?? {};
      const balance =
        deepFindNumber(balanceData ? gqlEntry(fintech ?? {}) : {}, /koin|coin/i) ??
        num(amount.buyer_all);
      const histEntry = historyPayload ? gqlEntry<any>(historyPayload) : undefined;
      const history: any[] = histEntry?.data?.MidasGetDepositHistory?.content ?? [];
      const transactions = history.slice(0, 10).map((t) => {
        const rawDate = t.date ?? t.time ?? t.createdAt ?? t.timestamp;
        const unix = typeof rawDate === 'number' ? rawDate : /^\d+$/.test(str(rawDate)) ? Number(rawDate) : undefined;
        return {
          amount: num(t.amount ?? t.value ?? t.nominal),
          label: str(t.description ?? t.desc ?? t.message ?? t.title) || null,
          date: unix ? new Date(unix * 1000).toISOString() : str(rawDate) || null,
          unix,
        };
      });
      const lines = [`🪙 **Tokopedia Coins:** ${formatCount(balance)}`];
      if (transactions.length) {
        lines.push('', '**Recent transactions:**');
        for (const t of transactions) {
          lines.push(
            `  • ${t.amount > 0 ? '+' : ''}${formatCount(t.amount)}${t.label ? ` · ${t.label}` : ''}${t.unix ? ` (${formatDateTime(t.unix)})` : t.date ? ` (${t.date})` : ''}`,
          );
        }
      } else {
        lines.push('No balance transactions yet.');
      }
      return {
        text: lines.join('\n'),
        data: {
          balance,
          transactions: transactions.map(({ amount: a, label, date }) => ({ amount: a, label, date })),
        },
      };
    },
  );
}
