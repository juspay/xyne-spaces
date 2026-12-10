/**
 * Trigram similarity computed the way Postgres's pg_trgm `similarity()` does, so a match scored here
 * agrees with the SQL it replaces:
 *  - lowercase the text and split it into words on anything that is not a letter or digit;
 *  - pad each word with two spaces in front and one behind ("  word ");
 *  - take every 3-character slice of each padded word, as a set;
 *  - similarity = shared trigrams / all distinct trigrams of both strings.
 */
export function trigrams(text: string): Set<string> {
  const out = new Set<string>();
  for (const word of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (!word) continue;
    const chars = Array.from(`  ${word} `);
    for (let i = 0; i + 3 <= chars.length; i++) out.add(chars.slice(i, i + 3).join(''));
  }
  return out;
}

export function trigramSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / (a.size + b.size - shared);
}
