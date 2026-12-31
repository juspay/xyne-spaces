import { getMarkdownTableLineIndexes } from './markdownTable';

const FENCE_OPEN_LINE_PATTERN = /^[ \t]{0,3}(`{3,}|~{3,})[^\n]*$/;
const FENCE_CLOSE_LINE_PATTERN = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/;
const MARKDOWN_LIST_ITEM_PATTERN = /^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/;
const BARE_URL_AT_START = /^https?:\/\/[^\s<>()]+/;
// The lookbehind starts each run once; without it a long run is read again from every mark.
const TRAILING_URL_PUNCTUATION = /(?<![.,!?;:])[.,!?;:]+$/;
const NATIVE_CODE_BLOCK_END_GUARD = '\n\u200B';
const CHAT_ARCHIVE_URL_WITH_SUFFIX_PATTERN =
  /^(https?:\/\/[^/\s<>()]+\/archives\/[A-Z0-9]+\/p\d{16})([A-Z][^\s<>()]*)$/;

const splitBareUrlCandidate = (raw: string): { url: string; suffix: string; trailing: string } => {
  const trailing = TRAILING_URL_PUNCTUATION.exec(raw)?.[0] ?? '';
  const withoutTrailing = trailing ? raw.slice(0, -trailing.length) : raw;
  const chatArchive = CHAT_ARCHIVE_URL_WITH_SUFFIX_PATTERN.exec(withoutTrailing);
  if (chatArchive) {
    return {
      url: chatArchive[1] ?? withoutTrailing,
      suffix: chatArchive[2] ?? '',
      trailing,
    };
  }
  return { url: withoutTrailing, suffix: '', trailing };
};

const MARKDOWN_LINK = /\[([^[\]]+)\]\(([^)]+)\)/g;

const replaceLinks = (text: string, link: RegExp, replacement: string): string => {
  // No link can end after the last ")"; searching there is slow for a run of "[a](".
  const end = text.lastIndexOf(')') + 1;
  return text.slice(0, end).replace(link, replacement) + text.slice(end);
};

/** Replaces each Markdown image and link with its label. */
export const markdownLinksToLabels = (markdown: string): string =>
  replaceLinks(
    replaceLinks(markdown, /!\[([^[\]]*)\]\([^)]+\)/g, '$1'),
    /\[([^[\]]+)\]\([^)]+\)/g,
    '$1',
  );

export const removeMarkdownLinks = (markdown: string): string =>
  replaceLinks(markdown, MARKDOWN_LINK, ' ');

/** The Markdown links in a text. Like above, it does not search after the last ")". */
export const matchMarkdownLinks = (markdown: string): RegExpMatchArray[] => [
  ...markdown.slice(0, markdown.lastIndexOf(')') + 1).matchAll(MARKDOWN_LINK),
];

/**
 * Where each `[label](url)` ends, keyed by the index of its `[`. One pass over the text:
 * searching again from every `[` froze the app on a message full of brackets.
 */
export const findMarkdownLinkEnds = (text: string): ReadonlyMap<number, number> => {
  const ends = new Map<number, number>();
  if (!text.includes('](')) return ends;

  let openLabels: number[] = [];
  // For every open `(`, the labels it is the url of.
  const openParens: number[][] = [];
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '\\') {
      index += 1;
      if (text[index] === '[') openLabels.push(index);
    } else if (char === '[') {
      openLabels.push(index);
    } else if (char === ']') {
      if (text[index + 1] === '(') {
        openParens.push(openLabels);
        index += 1;
      }
      openLabels = [];
    } else if (char === '(') {
      openParens.push([]);
    } else if (char === ')') {
      for (const label of openParens.pop() ?? []) ends.set(label, index + 1);
    }
  }
  return ends;
};

const linkBareUrlsInInlineMarkdown = (text: string): string => {
  const linkEnds = findMarkdownLinkEnds(text);
  let out = '';
  let cursor = 0;

  while (cursor < text.length) {
    const char = text[cursor];

    if (char === '[') {
      const linkEnd = linkEnds.get(cursor);
      if (linkEnd !== undefined) {
        out += text.slice(cursor, linkEnd);
        cursor = linkEnd;
        continue;
      }
    }

    if (char === '`') {
      const codeEnd = text.indexOf('`', cursor + 1);
      if (codeEnd !== -1) {
        out += text.slice(cursor, codeEnd + 1);
        cursor = codeEnd + 1;
        continue;
      }
    }

    if (text.startsWith('http', cursor)) {
      const match = BARE_URL_AT_START.exec(text.slice(cursor));
      if (match) {
        const raw = match[0];
        const { url, suffix, trailing } = splitBareUrlCandidate(raw);
        if (url.length > 0) {
          out += '[' + url + '](' + url + ')' + (suffix ? ' ' + suffix : '') + trailing;
          cursor += raw.length;
          continue;
        }
      }
    }

    out += char;
    cursor += 1;
  }

  return out;
};

const applyHardBreaksToInlineMarkdown = (text: string): string =>
  linkBareUrlsInInlineMarkdown(text)
    .split('\n\n')
    .map(block => {
      const lines = block.split('\n');
      const tableLineIndexes = getMarkdownTableLineIndexes(block);
      return lines
        .map((line, index) => {
          if (index === lines.length - 1) return line;

          // A newline before another list marker is structural Markdown. A
          // hard-break marker would make the next item part of the previous
          // item, which breaks marker alignment and native height measurement.
          // GFM table rows are structural for the same reason — the delimiter
          // row only parses as a table when the line is left exactly as built.
          const nextLine = lines[index + 1] ?? '';
          const nextLineIsStructural =
            MARKDOWN_LIST_ITEM_PATTERN.test(nextLine) || tableLineIndexes.has(index + 1);
          const isStructural = nextLineIsStructural || tableLineIndexes.has(index);
          return line + (isStructural ? '\n' : '  \n');
        })
        .join('');
    })
    .join('\n\n');

const splitFencedCodeBlocks = (markdown: string): Array<{ text: string; fenced: boolean }> => {
  const segments: Array<{ text: string; fenced: boolean }> = [];
  const lines = markdown.split(/(\n)/);
  let buffer = '';
  let fenceBuffer = '';
  let inFence = false;
  let fenceChar = '';
  let fenceLength = 0;

  const pushPlain = (): void => {
    if (!buffer) return;
    segments.push({ text: buffer, fenced: false });
    buffer = '';
  };

  const pushFence = (): void => {
    if (!fenceBuffer) return;
    segments.push({ text: fenceBuffer, fenced: true });
    fenceBuffer = '';
  };

  for (let index = 0; index < lines.length; index += 2) {
    const line = lines[index] ?? '';
    const newline = lines[index + 1] ?? '';
    const lineWithNewline = line + newline;
    const fenceMatch = line.match(FENCE_OPEN_LINE_PATTERN);

    if (!inFence && fenceMatch) {
      pushPlain();
      inFence = true;
      const marker = fenceMatch[1] ?? '';
      fenceChar = marker[0] ?? '';
      fenceLength = marker.length;
      fenceBuffer += lineWithNewline;
      continue;
    }

    if (inFence) {
      fenceBuffer += lineWithNewline;
      const closeMatch = line.match(FENCE_CLOSE_LINE_PATTERN);
      if (closeMatch) {
        const marker = closeMatch[1] ?? '';
        if ((marker[0] ?? '') === fenceChar && marker.length >= fenceLength) {
          inFence = false;
          fenceChar = '';
          fenceLength = 0;
          pushFence();
        }
      }
      continue;
    }

    buffer += lineWithNewline;
  }

  if (inFence) {
    buffer += fenceBuffer;
  } else {
    pushFence();
  }
  pushPlain();

  if (segments.length > 0) return segments;
  return [];
};

const endsWithFencedCodeBlock = (segments: Array<{ text: string; fenced: boolean }>): boolean => {
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (!segment || segment.text.trim().length === 0) continue;
    return segment.fenced;
  }

  return false;
};

// Code, a plain web image, or any other `![` that does not start one of our own emoji files.
const CODE_OR_IMAGE =
  /(?<!`)(`+)(?!`)[^`]+\1(?!`)|(?<![!\\])!\[([^[\]]*)\]\((https?:[^()[\]\s]+)\)|!\[(?!(?:\\[\\[\]]|[^\\[\]`<])*\]\(file:\/\/\/[\w./%~-]+\/emojis\/[\w.-]+\))/gi;

/**
 * The native renderer downloads images without a tap, which tells their host who read the
 * message and when. Turns web images into links and splits every other `![` with an invisible
 * character, so only our own emoji files stay images. Must run last, on the text being rendered.
 */
export const linkRemoteImages = (markdown: string): string => {
  // An image needs a `](` or a `]:`. Without either, `![` is text, such as Rust's `vec![0; 4]`.
  if (!markdown.includes('![') || !/\](?:\(|:)/.test(markdown)) return markdown;
  return markdown.replace(
    CODE_OR_IMAGE,
    (token: string, _ticks: string, alt?: string, url?: string) =>
      url ? `[${alt?.trim() || url}](${url})` : token.replace(/!\[/g, '!\u2060['),
  );
};

/**
 * md4c treats a lone newline as a soft break (rendered as a space). Promote
 * single newlines outside fenced code blocks to CommonMark hard breaks.
 */
const applyChatHardBreaks = (markdown: string): string => {
  const normalizedMarkdown = markdown.replace(/\r\n?/g, '\n');
  if (
    !normalizedMarkdown.includes('\n') &&
    !normalizedMarkdown.includes('```') &&
    !normalizedMarkdown.includes('~~~')
  ) {
    return linkBareUrlsInInlineMarkdown(normalizedMarkdown);
  }

  const segments = splitFencedCodeBlocks(normalizedMarkdown);
  if (segments.length > 0) {
    const prepared = segments
      .map(segment =>
        segment.fenced ? segment.text : applyHardBreaksToInlineMarkdown(segment.text),
      )
      .join('');

    return endsWithFencedCodeBlock(segments)
      ? `${prepared}${NATIVE_CODE_BLOCK_END_GUARD}`
      : prepared;
  }

  return applyHardBreaksToInlineMarkdown(normalizedMarkdown);
};

/** The one preparation step for chat markdown handed to the native renderer. */
export const prepareChatMarkdownForMd4c = (markdown: string): string =>
  linkRemoteImages(applyChatHardBreaks(markdown));
