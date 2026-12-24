import { highlightText } from '@xyne/shared';
import type { DisplaySearchResult } from '../types/search';

const HTML_TAG = /(<[^>]*>)/;
const HIGHLIGHT_TAG = /<\/?hi>/gi;

/** Highlights the text between HTML tags only: a word in a link's address must not be marked. */
function highlightHtml(html: string, query: string, mentionNames: string[] = []): string {
  return html
    .split(HTML_TAG)
    .map(part => (HTML_TAG.test(part) ? part : highlightText(part, query, mentionNames)))
    .join('');
}

/** A chat message, whose title is its channel's name. Desk mails are conversations too. */
const isChatMessage = (result: DisplaySearchResult): boolean =>
  result.type === 'conversation' && result.searchContext?.subApp !== 'DESK';

/** Results whose title the backend may not read: file names, canvas and call titles. */
const hasSearchedTitle = (result: DisplaySearchResult): boolean =>
  result.type === 'ticket' || result.type === 'attachment' || result.type === 'collection';

interface HighlightOptions {
  query: string;
  /** Names of the searched mentions: in a message each is marked as one phrase, not word by word. */
  mentionNames: string[];
  /** Mark the query's words where the backend did not, because it could not read the query or the result. */
  markWords: boolean;
}

/** The results with what was searched for marked (`<hi>`). Marks the backend made, from Vespa's own, are kept. */
export function highlightSearchResults(
  results: DisplaySearchResult[],
  { query, mentionNames, markWords }: HighlightOptions,
): DisplaySearchResult[] {
  const markUnmarked = (text: string): string =>
    markWords && !text.includes('<hi>') ? highlightHtml(text, query) : text;

  return results.map(result => {
    const { title, context } = result;
    const marksMentions = mentionNames.length > 0 && isChatMessage(result);
    return {
      ...result,
      ...(title && hasSearchedTitle(result) && { title: markUnmarked(title) }),
      ...(context && {
        context: marksMentions
          ? highlightHtml(context.replace(HIGHLIGHT_TAG, ''), query, mentionNames)
          : markUnmarked(context),
      }),
    };
  });
}
