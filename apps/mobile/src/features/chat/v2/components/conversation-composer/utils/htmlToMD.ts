import {
  convertParagraphsAndBreaksToMarkdown,
  normalizeChatMarkdownNewlines,
} from '@/src/utils/htmlParagraphsToMarkdown';
import { escapePlainTextMarkdownListMarkersInHtmlParagraphs } from '@/src/utils/escapePlainMarkdownListMarkers';
import { normalizeMessageHtmlForSend } from '@/src/utils/normalizeMessageHtml';
import { parseCustomEmojiFromImgAttrs } from '@/src/utils/customEmoji';
import {
  channelMentionLabelFromSpan,
  ensureSpacesBetweenMentionLinks,
  formatMentionMarkdownLink,
  groupMentionLabelFromSpan,
  replaceMentionLinks,
  userMentionLabelFromSpan,
  withMentionPrefix,
} from '@/src/utils/mentionHtmlToMarkdown';
import { stateMachineActor, type User } from '@/src/machines/stateMachine';
import { flowDefinitionToMarkdown, parseFlowJsonParts } from '@/src/utils/flowJsonMarkdown';
import { buildMarkdownCodeBlock } from '@/src/utils/markdownCodeFence';
import {
  MessageType,
  isForwardedMessageXml,
  parseForwardedMessageXml,
  type ParentMessageSummary,
} from '@xyne/shared';
/**
 * In-app mention targets (parsed in MessageContent onLinkPress). Re-exported
 * from the pure `mentionSchemes` module so parsers can depend on them without
 * pulling in this module's React Native transitive imports.
 */
export {
  MENTION_BROADCAST_SCHEME,
  MENTION_CHANNEL_SCHEME,
  MENTION_GROUP_SCHEME,
  MENTION_USER_SCHEME,
} from './mentionSchemes';

import {
  MENTION_BROADCAST_SCHEME,
  MENTION_CHANNEL_SCHEME,
  MENTION_GROUP_SCHEME,
  MENTION_USER_SCHEME,
} from './mentionSchemes';
import { convertHtmlListsToMarkdown } from './htmlListsToMarkdown';
import { convertHtmlTablesToMarkdown, quoteMarkdownHoistingTables } from './htmlTableToMarkdown';
import { stripMarkdownForPreview } from './markdownPreview';
import { normalizeMarkdownListIndentation } from '@/src/utils/markdownListNormalization';
import {
  capHtmlRuns,
  convertEmphasisTags,
  decodeBasicEntities,
  isUnsafeToConvert,
  stripHtmlTags,
  unsafeHtmlToText,
  wrapTagContent,
} from '@/src/utils/htmlText';
import {
  isUndecryptableMessage,
  UNDECRYPTABLE_MESSAGE_TEXT,
} from '@/src/utils/undecryptableMessage';

export { stripMarkdownForPreview } from './markdownPreview';

/**
 * Sentinel placeholder for inline custom emoji `<img data-emoji-id="..." alt=":name:">`.
 * `htmlToMD` emits this so the catch-all tag stripper doesn't drop emojis on the floor.
 * Resolved at render time by `ConversationComposerMarkdownBody` (or
 * `replaceEmojiPlaceholders` for plain-markdown paths):
 *   - markdown image `![:name:](file://...)` when the emoji is cached on disk
 *   - opaque placeholder while still loading (never `:name:` text)
 *   - `:name:` shortcode text only when fetch failed
 *
 * Format: `xemoji:{emojiId}:{urlEncodedName}:emojix`. ASCII-only so it survives both
 * the htmlToMD transforms (no `<`/`>`) and any text-encoding hops, and distinctive
 * enough that it cannot collide with real message text.
 */
const EMOJI_PLACEHOLDER_OPEN = 'xemoji:';
const EMOJI_PLACEHOLDER_CLOSE = ':emojix';
export const EMOJI_PLACEHOLDER_PATTERN = /xemoji:([^:]+):([^:]*):emojix/g;

const buildEmojiPlaceholder = (emojiId: string, name: string): string =>
  `${EMOJI_PLACEHOLDER_OPEN}${emojiId}:${encodeURIComponent(name)}${EMOJI_PLACEHOLDER_CLOSE}`;

/** Pull every distinct emoji id referenced by placeholders in `md`. */
export const extractEmojiIds = (md: string): string[] => {
  if (!md) return [];
  const ids = new Set<string>();
  for (const match of md.matchAll(EMOJI_PLACEHOLDER_PATTERN)) {
    if (match[1]) ids.add(match[1]);
  }
  return Array.from(ids);
};

/**
 * Word-joiner prefix forces `react-native-enriched-markdown` down its inline-image
 * path. Both iOS and Android decide between `image` (block, full-width) and
 * `inlineImage` (square, `inlineImage.size`) by checking whether the rendered
 * output's last char is `\n` or `\u200B`. A standalone emoji message would render
 * with an empty buffer -> block image at intrinsic size. Prepending `\u2060`
 * (invisible, no-line-break, not in the excluded set) guarantees the inline
 * branch - so custom emojis stay 20x20 even when alone in their paragraph.
 */
const INLINE_IMAGE_GUARD = '\u2060';

/** Replace every emoji placeholder using the resolved uri map. */
export const replaceEmojiPlaceholders = (
  md: string,
  uriMap: Record<string, string | null | undefined>,
): string => {
  if (!md) return md;
  return md.replace(EMOJI_PLACEHOLDER_PATTERN, (_, emojiId: string, encodedName: string) => {
    let name: string;
    try {
      name = decodeURIComponent(encodedName);
    } catch {
      name = encodedName;
    }
    const uri = uriMap[emojiId];
    const safeName = name || emojiId;
    if (uri) return `${INLINE_IMAGE_GUARD}![:${safeName}:](${uri})`;
    if (uri === null) return `:${safeName}:`;
    return buildEmojiPlaceholder(emojiId, name);
  });
};

export const normalizeActivityPreviewMarkdown = (markdown: string): string => {
  if (!markdown) return '';

  return stripMarkdownForPreview(markdown).replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
};

export const normalizeActivityPreviewText = (markdown: string): string => {
  if (!markdown) return '';

  return stripMarkdownForPreview(markdown).replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
};

function inlineCodeHtmlToText(innerHtml: string): string {
  let text = innerHtml;

  text = text.replace(
    /<span\b([^>]*\bdata-channel-mention[^>]*)>([^<]*(?:<(?!\/span>)[^<]*)*)<\/span>/gi,
    (_, attrs: string, inner: string) => channelMentionLabelFromSpan(attrs, inner),
  );
  text = text.replace(
    /<span\b([^>]*\bdata-user-id=["'][^"']*["'][^>]*)>([^<]*(?:<(?!\/span>)[^<]*)*)<\/span>/gi,
    (_, attrs: string, inner: string) => userMentionLabelFromSpan(attrs, inner),
  );
  text = text.replace(
    /<span\b([^>]*\bdata-mention-type=["']group["'][^>]*\bdata-group-id=["'][^"']*["'][^>]*)>([^<]*(?:<(?!\/span>)[^<]*)*)<\/span>/gi,
    (_, attrs: string, inner: string) => groupMentionLabelFromSpan(attrs, inner),
  );
  text = text.replace(
    /<span\b[^>]*\bdata-mention-type=["'](channel|here)["'][^>]*>[^<]*(?:<(?!\/span>)[^<]*)*<\/span>/gi,
    (_match, type: string) => `@${type}`,
  );

  return decodeBasicEntities(stripHtmlTags(text.replace(/<br\s*\/?>/gi, '\n')));
}

/**
 * Quoted content keeps its `>` prefix, except tables — see
 * `quoteMarkdownHoistingTables` for why a quoted table cannot render.
 *
 * The leading blank line is load-bearing: md4c only accepts `| --- |` as a
 * table underline while the current block still holds a single line
 * (`md4c.c`, `MD_LINE_TABLEUNDERLINE`). A header row appended to the previous
 * paragraph makes that block two lines deep, and the whole table degrades to
 * paragraph text.
 */
function blockquoteInnerToMarkdown(inner: string): string {
  const converted = quoteMarkdownHoistingTables(htmlToMDInternal(inner).markdown);
  return converted ? `\n\n${converted}\n\n` : '';
}

function codeBlockInnerToText(innerHtml: string): string {
  return decodeBasicEntities(
    stripHtmlTags(
      innerHtml
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/p>\s*<p\b[^>]*>/gi, '\n')
        .replace(/<p\b[^>]*>/gi, '')
        .replace(/<\/p>/gi, '\n'),
    ),
  ).trim();
}

/**
 * Converts HTML (from react-native-enriched + rawHtmlTransformer / TipTap / web) to Markdown.
 * Uses string transforms plus a small no-DOM tree parser for nested lists, so it works in React Native.
 *
 * Underline uses `__text__` → requires `EnrichedMarkdownText` `md4cFlags.underline: true`.
 * Strikethrough uses `~~text~~` (md4c always enables MD_FLAG_STRIKETHROUGH).
 *
 * Custom emoji `<img data-emoji-id="..." alt=":name:">` are preserved as opaque
 * `xemoji:id:name:emojix` placeholders. Use `replaceEmojiPlaceholders` (or the
 * `useResolvedEmojiMarkdown` hook) before handing the markdown to a renderer.
 */
type HtmlToMDResult = {
  markdown: string;
  hasSelfMention: boolean;
};

const htmlToMDInternal = (html: string, selfUserId?: string): HtmlToMDResult => {
  if (typeof html !== 'string' || html.trim() === '') {
    return { markdown: '', hasSelfMention: false };
  }
  if (isUndecryptableMessage(html)) {
    return { markdown: `*${UNDECRYPTABLE_MESSAGE_TEXT}*`, hasSelfMention: false };
  }

  // Flow-JSON blocks must be removed before the generic tag-stripper sees their
  // attribute value, because that value contains the message's raw <mention>
  // tokens. Keep any surrounding HTML in its original order so mixed messages
  // do not lose their non-Flow content.
  const flowParts = parseFlowJsonParts(html);
  if (flowParts.some(part => part.type === 'flow')) {
    const convertedParts = flowParts.map(part =>
      part.type === 'flow'
        ? { markdown: flowDefinitionToMarkdown(part.definition), hasSelfMention: false }
        : htmlToMDInternal(part.html, selfUserId),
    );
    return {
      markdown: normalizeMarkdownListIndentation(
        convertedParts
          .map(part => part.markdown)
          .filter(Boolean)
          .join('\n\n'),
      ),
      hasSelfMention: convertedParts.some(part => part.hasSelfMention),
    };
  }

  if (isUnsafeToConvert(html)) return { markdown: unsafeHtmlToText(html), hasSelfMention: false };

  let md = normalizeMessageHtmlForSend(capHtmlRuns(html));
  let hasSelfMention = false;

  // Block quotes must be handled before paragraphs are flattened or the tag
  // stripper removes the only signal that this was quoted text.
  md = md.replace(
    /<blockquote\b[^>]*>([^<]*(?:<(?!\/blockquote>)[^<]*)*)<\/blockquote>/gi,
    (_, inner: string) => blockquoteInnerToMarkdown(inner),
  );

  // 1. Code blocks: <pre...><code class="language-xxx">...</code></pre>
  md = md.replace(
    /<pre\b[^>]*>\s*<code\b[^>]*class="[^"]*language-(\w+)[^"]*"[^>]*>([^<]*(?:<(?!\/code>)[^<]*)*)<\/code>\s*<\/pre>/gi,
    (_, lang: string, text: string) => buildMarkdownCodeBlock(codeBlockInnerToText(text), lang),
  );

  // 2. Code blocks: <pre...><code>...</code></pre> (no language)
  md = md.replace(
    /<pre\b[^>]*>\s*<code\b[^>]*>([^<]*(?:<(?!\/code>)[^<]*)*)<\/code>\s*<\/pre>/gi,
    (_, text: string) => buildMarkdownCodeBlock(codeBlockInnerToText(text)),
  );

  // 2.5. Native react-native-enriched code blocks: <codeblock>...</codeblock>
  md = md.replace(
    /<codeblock\b[^>]*>([^<]*(?:<(?!\/codeblock>)[^<]*)*)<\/codeblock>/gi,
    (_, text: string) => buildMarkdownCodeBlock(codeBlockInnerToText(text)),
  );

  // 3. Inline code: <code>...</code> (not inside pre - simple case)
  md = md.replace(
    /<code\b(?![^>]*language-)[^>]*>([^<]*(?:<(?!\/code>)[^<]*)*)<\/code>/gi,
    (_, text: string) => `\`${inlineCodeHtmlToText(text)}\``,
  );

  // 3.5. Custom emoji `<img>` — dashboard (`data-emoji-id`), API stream, or legacy
  //      native `file://…/emojis/{id}.gif` from broken optimistic sends.
  md = md.replace(/<img\b([^>]*)\/?>/gi, (_, attrs: string) => {
    const parsed = parseCustomEmojiFromImgAttrs(attrs);
    if (!parsed) return '';
    return buildEmojiPlaceholder(parsed.emojiId, parsed.name);
  });

  // 4. Strikethrough — before generic spans are stripped (md4c: ~~text~~)
  md = wrapTagContent(md, 's|del|strike', '~~');
  md = md.replace(
    /<span\b[^>]*\bstyle="[^"]*text-decoration:\s*line-through\b[^"]*"[^>]*>([^<]*(?:<(?!\/span>)[^<]*)*)<\/span>/gi,
    '~~$1~~',
  );
  md = md.replace(
    /<span\b[^>]*\bclass="[^"]*\bline-through\b[^"]*"[^>]*>([^<]*(?:<(?!\/span>)[^<]*)*)<\/span>/gi,
    '~~$1~~',
  );

  // 5. Mentions — plain `[label](url)` via mentionHtmlToMarkdown; before bold/italic rules.
  md = md.replace(
    /<span\b([^>]*\bdata-channel-mention[^>]*)>([^<]*(?:<(?!\/span>)[^<]*)*)<\/span>/gi,
    (_, attrs: string, inner: string) => {
      const idMatch = /\bdata-channel-id=["']([^"']*)["']/.exec(attrs);
      const channelId = idMatch?.[1] ?? '';
      const label = channelMentionLabelFromSpan(attrs, inner);
      if (!channelId) return label;
      return formatMentionMarkdownLink(
        label,
        `${MENTION_CHANNEL_SCHEME}${encodeURIComponent(channelId)}`,
      );
    },
  );

  md = md.replace(
    /<span\b([^>]*\bdata-user-id=["']([^"']*)["'][^>]*)>([^<]*(?:<(?!\/span>)[^<]*)*)<\/span>/gi,
    (_, attrs: string, userId: string, inner: string) => {
      if (selfUserId && userId === selfUserId) hasSelfMention = true;
      const label = userMentionLabelFromSpan(attrs, inner);
      if (!userId) return label;
      return formatMentionMarkdownLink(
        label,
        `${MENTION_USER_SCHEME}${encodeURIComponent(userId)}`,
      );
    },
  );

  md = md.replace(
    /<span\b([^>]*\bdata-mention-type=["']group["'][^>]*\bdata-group-id=["']([^"']*)["'][^>]*)>([^<]*(?:<(?!\/span>)[^<]*)*)<\/span>/gi,
    (_, attrs: string, groupId: string, inner: string) => {
      const label = groupMentionLabelFromSpan(attrs, inner);
      if (!groupId) return label;
      return formatMentionMarkdownLink(
        label,
        `${MENTION_GROUP_SCHEME}${encodeURIComponent(groupId)}`,
      );
    },
  );

  // Broadcast mentions (@channel, @here). Real channel mentions carry
  // `data-channel-mention` / `data-channel-id` and were already consumed above;
  // what's left with `data-mention-type="channel"|"here"` is the dashboard/native
  // special-mention element.
  md = md.replace(
    /<(span|mention)\b[^>]*\bdata-mention-type=["'](channel|here)["'][^>]*>[^<]*(?:<(?!\/\1>)[^<]*)*<\/\1>/gi,
    (match, _tag: string, type: string) => {
      if (/\bdata-channel-mention\b/.test(match) || /\bdata-channel-id=/.test(match)) {
        return match;
      }
      const label = `@${type}`;
      return formatMentionMarkdownLink(label, `${MENTION_BROADCAST_SCHEME}${type}`);
    },
  );

  // 6. Inline styles from TipTap / dashboard (class-based prose)
  md = md.replace(
    /<span\b[^>]*\bstyle="[^"]*font-style:\s*italic\b[^"]*"[^>]*>([^<]*(?:<(?!\/span>)[^<]*)*)<\/span>/gi,
    '*$1*',
  );
  md = md.replace(
    /<span\b[^>]*\bstyle="[^"]*font-weight:\s*(?:bold|[67]00)\b[^"]*"[^>]*>([^<]*(?:<(?!\/span>)[^<]*)*)<\/span>/gi,
    '**$1**',
  );
  md = md.replace(
    /<span\b[^>]*\bstyle="[^"]*text-decoration:\s*underline\b[^"]*"[^>]*>([^<]*(?:<(?!\/span>)[^<]*)*)<\/span>/gi,
    '__$1__',
  );
  md = md.replace(
    /<span\b[^>]*\bclass="[^"]*\bitalic\b[^"]*"[^>]*>([^<]*(?:<(?!\/span>)[^<]*)*)<\/span>/gi,
    '*$1*',
  );
  md = md.replace(
    /<span\b[^>]*\bclass="[^"]*\bfont-semibold\b[^"]*"[^>]*>([^<]*(?:<(?!\/span>)[^<]*)*)<\/span>/gi,
    '**$1**',
  );
  md = md.replace(
    /<span\b[^>]*\bclass="[^"]*\bunderline\b[^"]*"[^>]*>([^<]*(?:<(?!\/span>)[^<]*)*)<\/span>/gi,
    '__$1__',
  );

  // 7–10. Bold, italic + underline, underline, italic
  md = convertEmphasisTags(md);

  // 11. Links: <a href="url">text</a>
  md = md.replace(
    /<a\b[^>]*href=["']([^"']*)["'][^>]*>([^<]*(?:<(?!\/a>)[^<]*)*)<\/a>/gi,
    '[$2]($1)',
  );

  // 12. Escape paragraph text that only looks like a Markdown list. Real
  // <ul>/<ol> structure is converted below and remains a list.
  md = escapePlainTextMarkdownListMarkersInHtmlParagraphs(md);

  // 12.5. Tables → GFM pipe rows. Before lists/paragraphs so the generic tag
  // stripper cannot flatten every cell into one run of text.
  md = convertHtmlTablesToMarkdown(md, cellHtml => htmlToMDInternal(cellHtml, selfUserId).markdown);

  // 13. Lists → markdown (before <p> flattens <li> contents)
  md = convertHtmlListsToMarkdown(md);

  // 14–15. Paragraphs / line breaks — tight chat newlines (empty <p> = blank line).
  md = convertParagraphsAndBreaksToMarkdown(md);
  md = normalizeChatMarkdownNewlines(md);

  // 16. Strip remaining tags
  md = stripHtmlTags(md);

  // 17. Entities
  md = decodeBasicEntities(md);

  // Normalize after all HTML has been removed so list structure is decided from
  // the exact Markdown that the paint and native renderers will consume.
  md = normalizeMarkdownListIndentation(md);

  md = ensureSpacesBetweenMentionLinks(md);

  return { markdown: md.trim(), hasSelfMention };
};

let directoryUsers: readonly User[] = [];
let directoryNames = new Map<string, string>();

/** The person's name in the loaded user directory. */
const directoryUserName = (encodedId: string): string | undefined => {
  const { users } = stateMachineActor.getSnapshot().context;
  if (users !== directoryUsers) {
    directoryUsers = users;
    directoryNames = new Map(users.map(user => [user.id, user.displayName || user.name]));
  }
  try {
    return directoryNames.get(decodeURIComponent(encodedId));
  } catch {
    return undefined;
  }
};

/**
 * Labels each user mention with that person's own name: the label in the message is whatever the
 * sender typed. A person who isn't in the directory keeps the typed label.
 */
export const labelUserMentionsFromDirectory = (markdown: string): string =>
  replaceMentionLinks(markdown, (link, _label, url) => {
    const name =
      url.startsWith(MENTION_USER_SCHEME) &&
      directoryUserName(url.slice(MENTION_USER_SCHEME.length));
    return name ? formatMentionMarkdownLink(withMentionPrefix(name, '@'), url) : link;
  });

/** The directory names of the people a stored message mentions, to notice when one changes. */
export const mentionedDirectoryNames = (content: string | null | undefined): string =>
  Array.from(
    (content ?? '').matchAll(/(?:data-user-id=\\?["']|xyne:\/\/user\/)([^"'\\)\s>]*)/g),
    match => directoryUserName(match[1] ?? '') ?? '',
  ).join('|');

export const htmlToMD = (html: string): string =>
  labelUserMentionsFromDirectory(htmlToMDInternal(html).markdown);

/** Markdown for the compact replied-to-thread preview, including custom emoji placeholders. */
export const getParentMessagePreviewMarkdown = (parent: ParentMessageSummary | null): string => {
  if (!parent?.content?.trim()) return '';
  if (parent.msgType !== MessageType.FORWARDED && !/<ForwardedMessage\b/i.test(parent.content)) {
    return htmlToMD(parent.content);
  }
  const forwarded = isForwardedMessageXml(parent.content)
    ? parseForwardedMessageXml(parent.content)
    : null;
  return htmlToMD(forwarded?.optionalText || forwarded?.content || '');
};

export const htmlToMDWithSelfMention = (html: string, selfUserId?: string): HtmlToMDResult =>
  htmlToMDInternal(html, selfUserId);
