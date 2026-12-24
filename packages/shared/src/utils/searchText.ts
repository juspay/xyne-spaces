/** What the backend has to know about a searched text it cannot read. */
export interface SearchTextInfo {
  /** The text is one exact phrase: the user put it in double quotes. */
  exactMatch: boolean;
  /** Its words, as separated by white space: the rank profiles' `query_length`. */
  wordCount: number;
  /** Long enough to be searched by meaning too. */
  semantic: boolean;
}

export interface PreparedSearchText extends SearchTextInfo {
  /** The text as Vespa takes it; empty when it has no letter or digit to search for. */
  text: string;
}

/** Shorter texts say too little to be searched by meaning. */
const MIN_SEMANTIC_CHARS = 4;

/** `query` with Vespa's operator characters escaped; empty when it has no letter or digit, which Vespa cannot parse. */
export function escapeSearchText(query: string): string {
  const trimmed = query.trim();
  return /[a-zA-Z0-9]/.test(trimmed) ? trimmed.replace(/[\\"!()[\]:*?|&~^$']/g, '\\$&') : '';
}

/** A query wrapped in double quotes, with something in them, is searched as an exact phrase. */
export function isExactSearch(query: string): boolean {
  const trimmed = query.trim();
  return (
    trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.slice(1, -1).trim().length > 0
  );
}

/**
 * A typed query made ready to be encrypted: everything that has to read it is done here, before the backend.
 * `phrases: false` for a search where quotes have no meaning.
 */
export function prepareSearchText(query: string, { phrases = true }: { phrases?: boolean } = {}): PreparedSearchText {
  const exactMatch = phrases && isExactSearch(query);
  const searched = exactMatch ? query.trim().slice(1, -1).trim() : query.trim();
  return {
    text: escapeSearchText(searched),
    exactMatch,
    wordCount: searched.split(/\s+/).filter(Boolean).length,
    semantic: searched.length >= MIN_SEMANTIC_CHARS,
  };
}
