const CITATION_BLOCK_RE = /\s*<citation\b[^>]*>([\s\S]*?)<\/citation>\s*/gi;
const CLF_TOKEN_RE = /([【[⟦])(clf-[A-Za-z0-9_.:-]+#\d+)([】\]⟧])/g;

/** An agent's text without its citation blocks and tokens. */
export const stripCitations = (text: string): string => text.replace(CITATION_BLOCK_RE, '').replace(CLF_TOKEN_RE, '');
