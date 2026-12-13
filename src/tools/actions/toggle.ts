import { gqlEntry } from '../../api/client.js';
import type { CollectedResponse } from '../../browser/capture.js';

export const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export const find = (got: CollectedResponse[], match: string): CollectedResponse | undefined =>
  got.find((c) => c.url.includes(match));

/** A GraphQL entry with no errors is success; anything else (or no response) is not. */
export const succeeded = (c: CollectedResponse | undefined): boolean => {
  if (!c) return false;
  const entry = gqlEntry<any>(c.json);
  if (Array.isArray(entry?.errors) && entry.errors.length) return false;
  if (typeof entry?.error === 'number' && entry.error) return false;
  return true;
};
