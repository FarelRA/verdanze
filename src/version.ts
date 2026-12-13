import { readFileSync } from 'node:fs';

// Read from package.json at runtime so the reported version can't drift
// from the published package version. Resolves from both src/ (tsx) and
// build/ (compiled), which sit one level below the package root.
const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf-8'),
) as { version: string; engines: { node: string } };

export const VERSION = pkg.version;
export const NODE_RANGE = pkg.engines.node;
