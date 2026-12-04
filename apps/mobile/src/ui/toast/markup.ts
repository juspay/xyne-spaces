export type ParsedMarkup = {
  text: string;
  /** Flat `[start, end, start, end…]` UTF-16 offsets into `text`. */
  bold: number[];
};

/**
 * `**bold**` in a toast's description, read out into plain text and the
 * ranges to embolden. A `**` with no partner is left as written, and `\*`
 * is a literal asterisk.
 */
export function parseToastMarkup(source: string): ParsedMarkup {
  let text = '';
  const bold: number[] = [];
  let openAt: number | null = null;

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (char === '\\' && source[i + 1] === '*') {
      text += '*';
      i += 1;
      continue;
    }
    if (char === '*' && source[i + 1] === '*') {
      if (openAt === null) {
        openAt = text.length;
      } else {
        if (text.length > openAt) bold.push(openAt, text.length);
        openAt = null;
      }
      i += 1;
      continue;
    }
    text += char;
  }

  if (openAt !== null) {
    // Unclosed: put the marker back where it stood.
    text = text.slice(0, openAt) + '**' + text.slice(openAt);
  }

  return { text, bold };
}

/** Text from users — a name, a title — made safe to put inside markup. */
export function escapeToastMarkup(text: string): string {
  return text.replace(/\*/g, '\\*');
}
