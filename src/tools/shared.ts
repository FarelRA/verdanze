import type {
  ShapeOutput,
  ZodRawShapeCompat,
} from '@modelcontextprotocol/sdk/server/zod-compat.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { BASE_URL } from '../browser/config.js';
import { ToolError } from '../utils/errors.js';
import type { ToolOutput } from '../utils/errors.js';

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: ZodRawShapeCompat;
  outputSchema?: ZodRawShapeCompat;
  annotations: ToolAnnotations;
  handler: (args: Record<string, unknown>) => Promise<string | ToolOutput>;
}

/**
 * Every tool, populated by the register* functions (see tools/register.ts).
 * The daemon runs these handlers; thin MCP clients only forward calls to it.
 * A handler returns the text to show, or `{ text, data }` when the tool
 * declares an outputSchema, with `data` matching it. Throw a ToolError (or
 * let any error escape) to report a failure; see withErrorHandling.
 */
export const TOOLS: ToolDef[] = [];

export function defineTool<S extends ZodRawShapeCompat>(
  name: string,
  config: {
    description: string;
    inputSchema: S;
    outputSchema?: ZodRawShapeCompat;
    annotations: ToolAnnotations;
  },
  handler: (args: ShapeOutput<S>) => Promise<string | ToolOutput>,
): void {
  TOOLS.push({
    name,
    description: config.description,
    inputSchema: config.inputSchema,
    outputSchema: config.outputSchema,
    annotations: config.annotations,
    handler: handler as ToolDef['handler'],
  });
}

export const READ_ONLY = { readOnlyHint: true, idempotentHint: true, openWorldHint: true } as const;

/** Read-only tools over the user's own account data (closed world). */
export const ACCOUNT_READ = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/**
 * Shop ID to domain slug, learned from traffic this server has already
 * seen (search results, PDP loads, shop pages). Tokopedia shop pages are
 * addressed by domain slug, and no page resolves a numeric shop ID to its
 * domain, so by-ID shop tools resolve through this map.
 */
const shopDomains = new Map<string, string>();

export function rememberShopDomain(shopId: number | string, domain: string | null | undefined): void {
  const slug = domain?.trim().replace(/^@/, '');
  // A numeric shop id past 2^53 has already lost precision; keying on its
  // rounded string would never match the exact id a caller resolves with.
  if (typeof shopId === 'number' && !Number.isSafeInteger(shopId)) return;
  if (slug && Number(shopId) > 0) shopDomains.set(String(shopId), slug);
}

export function resolveShopDomain(shopId: string): string {
  const slug = shopDomains.get(String(shopId));
  if (!slug) {
    throw new ToolError(
      `Shop ${shopId} is not known yet: Tokopedia addresses shops by domain slug, and no page resolves a numeric shop ID to its domain. ` +
        'Run search_products or search_shops first so the shop is seen, or pass the shop username to get_shop_info.',
    );
  }
  return slug;
}

/** An ID that is interpolated into a Tokopedia URL, so digits only. */
export const numericId = (description: string) =>
  z.string().regex(/^\d+$/, 'must be a numeric ID').describe(description);

export const limitArg = (max: number, fallback: number, noun: string) =>
  z
    .number()
    .int()
    .min(1)
    .max(max)
    .default(fallback)
    .describe(`Max ${noun}, 1-${max} (default: ${fallback})`);

export const productArgs = {
  shopId: numericId('Numeric shop ID (from search_products)').optional(),
  itemId: numericId('Numeric item ID (the 🆔 in search_products)').optional(),
  url: z
    .string()
    .url()
    .optional()
    .describe(
      `Full product URL, e.g. ${BASE_URL}/product/78730497/47060432055, instead of the IDs`,
    ),
};

export interface ProductIds {
  shopId: string;
  itemId: string;
}

export function parseProductUrl(url: string): ProductIds | null {
  const m = url.match(/\/product\/(\d+)\/(\d+)/) ?? url.match(/-i\.(\d+)\.(\d+)/);
  return m ? { shopId: m[1], itemId: m[2] } : null;
}

export function parseProductRef(ref: string): ProductIds | null {
  const ids = /^\s*(\d+)\s*[/.,:\s]\s*(\d+)\s*$/.exec(ref);
  return ids ? { shopId: ids[1], itemId: ids[2] } : parseProductUrl(ref);
}

export function requireProductIds(args: {
  shopId?: string;
  itemId?: string;
  url?: string;
}): ProductIds {
  // Exactly one ID is never enough, and is never quietly overridden by a URL.
  if (Boolean(args.shopId) !== Boolean(args.itemId)) {
    throw new ToolError('Please provide both `shopId` and `itemId`, or a full product `url`.');
  }
  const ids =
    args.shopId && args.itemId
      ? { shopId: args.shopId, itemId: args.itemId }
      : args.url
        ? parseProductUrl(args.url)
        : null;
  if (!ids)
    throw new ToolError('Please provide both `shopId` and `itemId`, or a full product `url`.');
  return ids;
}
