/**
 * Blocks as every contentHash hashes them: sorted keys, JSON's undefined rules (an object drops the key, an array
 * holds null). The same on both sides of a JSON hop, and for blocks a doc renders.
 */
export const canonicalBlocks = (v: unknown): unknown =>
  v === undefined ? null : v === null || typeof v !== 'object' ? v : Array.isArray(v) ? v.map(canonicalBlocks)
    : Object.fromEntries(Object.keys(v).sort().filter(k => (v as Record<string, unknown>)[k] !== undefined)
      .map(k => [k, canonicalBlocks((v as Record<string, unknown>)[k])]));
