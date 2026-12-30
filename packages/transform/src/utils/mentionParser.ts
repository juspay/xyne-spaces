// User and group mention spans in message HTML (code blocks ignored). Used by the
// spanMentionUserIds / spanMentionGroupIds extractors (src/extract.ts); @xyne/shared re-exports it for
// the clients.

/**
 * Extract user IDs from HTML content containing user mentions
 * Parses spans with data-mention-type="user" and extracts data-user-id
 *
 * Example HTML:
 * <span data-mention-type="user" data-user-id="cmhsw8f3p0021d8sefvk55yzi">@System Administrator</span>
 *
 * @param htmlContent - HTML content containing mentions
 * @returns Array of unique user IDs
 */
/**
 * Remove <pre>…</pre> and <code>…</code> regions from HTML before mention
 * extraction. A mention span that lives inside a code block/inline code is a
 * false positive (e.g. `@name` inside an email in a SQL snippet) and must NOT
 * produce a notification. Kept as a string transform (no DOM) so it works in
 * both the browser and Node/worker contexts that share this module.
 *
 * The attribute class excludes '<' as well as '>': message bodies are attacker
 * controlled, and `[^>]*` lets a run of unterminated '<pre' re-scan the tail
 * from every position (js/polynomial-redos). A real tag's attributes cannot
 * contain a raw '<', so nothing valid is lost.
 */
export function stripCodeRegions(htmlContent: string): string {
  return (
    // Balanced regions: strip just the <pre>…</pre> / <code>…</code> span.
    withoutBalanced(withoutBalanced(htmlContent, 'pre'), 'code')
      // Unclosed / mismatched openers: a <pre/<code with no matching close is
      // left untouched by the balanced pass above, so its mention spans would
      // still be extracted and notify — while the DOM renderer auto-closes the
      // tag at end-of-input and flattens them (a notify-without-chip
      // divergence). Mirror the DOM: strip from the dangling opener to
      // end-of-string. Runs after the balanced pass so well-formed trailing
      // regions are already removed, and never backtracks (js/polynomial-redos).
      .replace(/<pre\b[^<>]*>[\s\S]*$/i, ' ')
      .replace(/<code\b[^<>]*>[\s\S]*$/i, ' ')
  );
}

/**
 * `html` with every `<tag …>…</tag>` replaced by a space, as `/<tag\b[^<>]*>[\s\S]*?<\/tag>/gi` did, found
 * by plain scans: the lazy pattern re-scans the rest of the text from every unclosed opener.
 */
function withoutBalanced(html: string, tag: string): string {
  const lower = html.toLowerCase();
  const open = `<${tag}`;
  const close = `</${tag}>`;
  let out = '';
  let from = 0;
  for (let at = lower.indexOf(open); at !== -1; ) {
    const name = /[a-z0-9_]/.test(lower.charAt(at + open.length));
    const tagEnd = name ? -1 : nextBracket(lower, at + open.length);
    if (tagEnd === -1 || lower[tagEnd] !== '>') {
      at = lower.indexOf(open, at + 1);
      continue;
    }
    const closeAt = lower.indexOf(close, tagEnd);
    if (closeAt === -1) break;
    out += `${html.slice(from, at)} `;
    from = closeAt + close.length;
    at = lower.indexOf(open, from);
  }
  return out + html.slice(from);
}

/** Where the next `<` or `>` in `text` from `at` is, or -1: never past the first of them. */
function nextBracket(text: string, at: number): number {
  const bracket = /[<>]/g;
  bracket.lastIndex = at;
  return bracket.exec(text)?.index ?? -1;
}

/**
 * Each `<span …>` tag whose text runs, with no tag inside, to its `</span>`: what
 * `/<span\b[^<>]*>(?:[^<]*)<\/span>/gi` matches, one tag at a time so it stays linear on any input.
 */
export function closedSpans(content: string): { tag: string; text: string }[] {
  const found: { tag: string; text: string }[] = [];
  for (const match of content.matchAll(/<span\b[^<>]*>/gi)) {
    const end = match.index + match[0].length;
    const next = content.indexOf('<', end);
    if (next !== -1 && content.slice(next, next + 7).toLowerCase() === '</span>') found.push({ tag: match[0], text: content.slice(end, next) });
  }
  return found;
}

// One <span ...> tag per match, stopping at the next tag, then each tag read on its own. A single
// regex spanning the attributes ([^>]* on both sides) re-scans the rest of the message from every
// unclosed '<span' (js/polynomial-redos); a real tag's attributes never hold a raw '<'.
const SPAN_TAG = /<span\b[^<>]*>/g;

function mentionIds(htmlContent: string, type: 'user' | 'group', idAttr: RegExp): string[] {
  const typeAttr = type === 'user' ? /data-mention-type=["']user["']/ : /data-mention-type=["']group["']/;
  const ids: string[] = [];
  // Ignore mentions nested inside code blocks / inline code.
  for (const [tag] of stripCodeRegions(htmlContent).matchAll(SPAN_TAG)) {
    if (!typeAttr.test(tag)) continue;
    const id = tag.match(idAttr)?.[2];
    if (id) ids.push(id);
  }
  return [...new Set(ids)];
}

export function extractUserMentions(htmlContent: string): string[] {
  // Either quote style: Slack blocks/attachments emit single-quoted spans (isStringified).
  return mentionIds(htmlContent, 'user', /data-user-id=(["'])([^"']+)\1/);
}

/**
 * Extract group IDs from HTML content containing group mentions
 * Parses spans with data-mention-type="group" and extracts data-group-id
 *
 * Example HTML:
 * <span data-mention-type="group" data-group-id="cmhsw8f310012d8seyjqnrwwl">@DEVELOPER</span>
 *
 * @param htmlContent - HTML content containing mentions
 * @returns Array of unique group IDs
 */
export function extractGroupMentions(htmlContent: string): string[] {
  return mentionIds(htmlContent, 'group', /data-group-id=(["'])([^"']+)\1/);
}

/**
 * Extract both user and group mentions from HTML content
 *
 * @param htmlContent - HTML content containing mentions
 * @returns Object with arrays of user IDs and group IDs
 */
export function extractAllMentions(htmlContent: string): {
  userIds: string[];
  groupIds: string[];
} {
  return {
    userIds: extractUserMentions(htmlContent),
    groupIds: extractGroupMentions(htmlContent),
  };
}

/**
 * The names of the users mentioned, one per user in the order extractMentions finds them: a `<userid:…>` token's id
 * (it carries no name) and a span's `data-username`. Copied from the backend's extractMentionsFromContent
 * (apps/backend/src/utils/mentionUtils.ts), whose `username`s a ticket indexes as `ticketMentions`; its legacy ZWSP
 * `@name` handles are left out, as they need a user lookup.
 */
export function extractMentionUsernames(text: string): string[] {
  const content = stripCodeRegions(text);
  const seenUserIds = new Set<string>();
  const usernames: string[] = [];

  for (const match of content.matchAll(/<userid:([\w-]+)>/g)) {
    const userId = match[1]!;
    if (seenUserIds.has(userId)) continue;
    seenUserIds.add(userId);
    usernames.push(userId);
  }

  for (const { tag: spanTag } of closedSpans(content)) {
    const userId = spanTag.match(/data-user-id=["']([^"']+)["']/i)?.[1];
    const username = spanTag.match(/data-username=["']([^"']+)["']/i)?.[1];
    if (!userId || !username || seenUserIds.has(userId)) continue;
    seenUserIds.add(userId);
    usernames.push(username);
  }

  return usernames;
}

/**
 * Channel ids from `#channel` reference spans (data-channel-mention -> data-channel-id), excluding
 * the id-less `@channel` keyword. Copied from the backend's extractChannelMentions
 * (apps/backend/src/utils/mentionParser.ts); keep the two in step.
 */
export function extractChannelMentionIds(htmlContent: string): string[] {
  // Every span tag, then the attribute checked in it: one `[^<>]*` per tag, so a long tag is scanned once.
  const spanRegex = /<span[^<>]*>/g;
  // Accept either quote style: Slack blocks/attachments emit single-quoted spans (isStringified).
  const channelIdRegex = /data-channel-id=(["'])([^"']+)\1/;

  const channelIds = [...htmlContent.matchAll(spanRegex)]
    .filter(spanMatch => spanMatch[0].includes('data-channel-mention'))
    .map(spanMatch => spanMatch[0].match(channelIdRegex)?.[2] ?? null)
    .filter((id): id is string => id !== null);

  return [...new Set(channelIds)];
}
