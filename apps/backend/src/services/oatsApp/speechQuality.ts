// How far two transcripts of the same speech are apart, as numbers: the transcripts themselves are
// neither stored nor logged.

export interface Difference {
  /** Words of the first transcript. */
  words: number;
  /** Words to add, drop or replace to get from one to the other, as a share of the first's; at most 1. */
  share: number;
}

/** Enough for ten minutes of speech, and a few milliseconds to compare. */
const MAX_WORDS = 1_500;

const wordsOf = (text: string): string[] =>
  (
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  ).slice(0, MAX_WORDS);

export function differenceBetween(first: string, second: string): Difference {
  const [from, to] = [wordsOf(first), wordsOf(second)];
  let row = to.map((_, column) => column + 1);
  from.forEach((word, line) => {
    let diagonal = line;
    let left = line + 1;
    row = to.map((other, column) => {
      const above = row[column]!;
      const cost = Math.min(above + 1, left + 1, diagonal + (word === other ? 0 : 1));
      diagonal = above;
      left = cost;
      return cost;
    });
  });
  const edits = to.length === 0 ? from.length : row[to.length - 1]!;
  return { words: from.length, share: Math.min(1, Math.round((edits / Math.max(from.length, 1)) * 1000) / 1000) };
}
