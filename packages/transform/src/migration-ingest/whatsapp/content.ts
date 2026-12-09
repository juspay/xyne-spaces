/**
 * A WhatsApp chat export's text, as the WhatsApp import reads and renders it. Pure, so the same
 * code runs next to the plaintext (the transformer: ingest parsers and the
 * `whatsappImportedMessage` compose template) and in the backend with encryption off; the
 * dashboard uses the naming helpers on the archive it opens.
 */

/** Bidi and other invisible marks WhatsApp puts around names, numbers and file names. */
const CONTROL_CHARS = /[‎‏‪-‮⁦-⁩]/g;
/** CONTROL_CHARS plus the non-breaking space, for message bodies and file references. */
const CONTENT_CONTROL_CHARS = /[‎‏‪-‮⁦-⁩ ]/g;

export const stripWhatsAppControlChars = (value: string): string => value.replace(CONTROL_CHARS, '');

/** A sender's name as the import compares it: trimmed, inner whitespace collapsed. */
export const normalizeWhatsAppName = (value: string): string => value.trim().replace(/\s+/g, ' ');

/** The key a name is looked up by: normalized and lowercased. */
export const whatsappNameKey = (value: string): string => normalizeWhatsAppName(value).toLowerCase();

/**
 * A media file name or a message's reference to one, as the two are matched: trimmed, invisible
 * marks and trailing punctuation removed, lowercased.
 */
export const whatsappMediaLookupText = (value: string): string =>
  value
    .trim()
    .replace(CONTENT_CONTROL_CHARS, '')
    .replace(/[.)\],;:!?]+$/g, '')
    .toLowerCase();

/**
 * Whether a "sender" is a phone number (an unsaved contact) rather than a name: then it is not
 * people data the workspace already holds readable, and the import keeps it encrypted.
 */
export function isWhatsAppPhoneNumber(sender: string): boolean {
  const value = stripWhatsAppControlChars(sender).trim();
  return /^\+?[\d\s().-]+$/.test(value) && (value.match(/\d/g)?.length ?? 0) >= 7;
}

const sanitizeChatName = (value: string): string | null => value.replace(/^WhatsApp Chat (with |[-–] ?)/i, '').trim() || null;

const baseName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? '';
const parentName = (path: string): string => {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 2]! : '';
};

/**
 * The chat's name from its export: the chat file's own name (`WhatsApp Chat with Asha.txt`),
 * else for `_chat.txt` its folder's, else the archive's (without `.zip`).
 */
export function deriveWhatsAppChatName(chatFilePath: string, archiveName?: string | null): string | null {
  const name = baseName(chatFilePath).replace(/\.txt$/i, '');
  if (name !== '_chat') return sanitizeChatName(name);
  const folder = sanitizeChatName(parentName(chatFilePath));
  if (folder) return folder;
  return archiveName ? sanitizeChatName(archiveName.replace(/\.zip$/i, '')) : null;
}

/** Which `.txt` file of an archive is the chat: `_chat.txt`, else one named like a chat, else the shortest path. */
export function pickWhatsAppChatFile(paths: readonly string[]): string | null {
  const texts = paths.filter(path => /\.txt$/i.test(path));
  const ranked = [...texts].sort((left, right) => {
    const l = baseName(left).toLowerCase();
    const r = baseName(right).toLowerCase();
    if (l === '_chat.txt') return -1;
    if (r === '_chat.txt') return 1;
    if (l.includes('chat')) return -1;
    if (r.includes('chat')) return 1;
    return left.length - right.length;
  });
  return ranked[0] ?? null;
}

// ── Mentions ──

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The names a body may mention (`@Asha Rao`, or `@Asha` when only one of them is an Asha), each
 * by its key, to the name it stands for. Built from the import's name → email mapping, in the
 * parser (which reports who is mentioned) and in the compose template (which renders them) alike,
 * so the two agree.
 */
export function whatsappMentionLookup(names: readonly string[]): Map<string, string> {
  const lookup = new Map<string, string>();
  const canonical = names.map(normalizeWhatsAppName).filter(Boolean);
  for (const name of canonical) lookup.set(name.toLowerCase(), name);
  for (const name of canonical) {
    const first = name.split(' ')[0]!.toLowerCase();
    if (first && !lookup.has(first)) lookup.set(first, name);
  }
  return lookup;
}

function mentionRegex(lookup: Map<string, string>): RegExp | null {
  if (lookup.size === 0) return null;
  const alternation = [...lookup.keys()]
    .sort((left, right) => right.length - left.length)
    .map(key => escapeRegex(key).replace(/ /g, '[\\s\\u00a0]+'))
    .join('|');
  return new RegExp(`(^|[\\s(])@(?:~\\s*)?(${alternation})(?=$|[\\s).,!?;:])`, 'giu');
}

/** The mapped names `content` mentions as rendered mentions, each once. */
export function findWhatsAppMentions(content: string, lookup: Map<string, string>): string[] {
  const regex = mentionRegex(lookup);
  if (!regex) return [];
  const found = new Set<string>();
  for (const match of stripContentControls(content).matchAll(regex)) {
    const name = lookup.get(whatsappNameKey(match[2] ?? ''));
    if (name) found.add(name);
  }
  return [...found];
}

/**
 * The mapped names `content` mentions anywhere (`@Asha Rao`, full names only): the people a chat
 * brings in besides its senders, who must resolve before it is imported.
 */
export function findWhatsAppParticipantMentions(content: string, names: readonly string[]): string[] {
  const canonical = names.map(name => name.trim()).filter(Boolean);
  if (canonical.length === 0) return [];
  const byKey = new Map(canonical.map(name => [whatsappNameKey(name), name]));
  const alternation = canonical.map(escapeRegex).join('|');
  const regex = new RegExp(`@(?:~\\s*)?(${alternation})(?=$|[\\s).,!?;:])`, 'giu');
  const found = new Set<string>();
  for (const match of content.matchAll(regex)) {
    const name = byKey.get(whatsappNameKey(match[1] ?? ''));
    if (name) found.add(name);
  }
  return [...found];
}

// ── Rendering ──

const stripContentControls = (value: string): string => value.replace(CONTENT_CONTROL_CHARS, '');

const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const escapeAttribute = (value: string): string => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const CHANNEL_MENTION_HTML = '<span class="chat-input-special-mention" data-mention-type="channel" contenteditable="false">@channel</span>';

const convertBroadcastMentions = (html: string): string =>
  html.replace(/(^|[\s(])@all(?=$|[\s).,!?;:])/gi, (_match, prefix: string) => `${prefix}${CHANNEL_MENTION_HTML}`);

/** WhatsApp's markup (`*bold*`, `_italic_`, `~strike~`, code, lists, quotes, headings) on escaped text, as HTML. */
function convertFormatting(escapedText: string): string {
  const inline = escapedText
    .replace(/```([\s\S]+?)```/g, '<code>$1</code>')
    .replace(/`(\S(?:[^`\n]*\S)?)`/g, '<code>$1</code>')
    .replace(/\*(\S(?:[^*\n]*\S)?)\*/g, '<strong>$1</strong>')
    .replace(/_(\S(?:[^_\n]*\S)?)_/g, '<em>$1</em>')
    .replace(/~(\S(?:[^~\n]*\S)?)~/g, '<del>$1</del>');

  const output: string[] = [];
  let listItems: string[] = [];
  let blockquoteLines: string[] = [];
  const flushList = (): void => {
    if (listItems.length > 0) {
      output.push(`<ul>${listItems.join('')}</ul>`);
      listItems = [];
    }
  };
  const flushBlockquote = (): void => {
    if (blockquoteLines.length > 0) {
      output.push(`<blockquote>${blockquoteLines.join('<br>')}</blockquote>`);
      blockquoteLines = [];
    }
  };

  for (const line of inline.split('\n')) {
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      flushList();
      flushBlockquote();
      output.push(`<h${heading[1]!.length}>${heading[2]}</h${heading[1]!.length}>`);
      continue;
    }
    const listItem = /^[*•-]\s+(.*)$/.exec(line);
    if (listItem) {
      flushBlockquote();
      listItems.push(`<li>${listItem[1]}</li>`);
      continue;
    }
    const quote = /^(?:&gt;|>)\s?(.*)$/.exec(line);
    if (quote) {
      flushList();
      blockquoteLines.push(quote[1]!);
      continue;
    }
    flushList();
    flushBlockquote();
    output.push(line);
  }
  flushList();
  flushBlockquote();
  return output.join('\n');
}

const formatted = (text: string): string => convertFormatting(escapeHtml(text));

const userMentionHtml = (userId: string, username: string): string =>
  `<span class="chat-input-mention" data-mention="true" data-mention-type="user" data-user-id="${escapeAttribute(userId)}" data-username="${escapeAttribute(username)}">@${escapeHtml(username)}</span>`;

export type WhatsAppMentionUser = { userId: string; displayName: string };

/**
 * A message's HTML: WhatsApp markup converted, `@all` as a channel mention, and each mention
 * `lookup` knows rendered as a mention of the user `users` resolves its name to (by name key);
 * a mention of a name that did not resolve stays text.
 */
export function renderWhatsAppMessageHtml(
  content: string,
  lookup: Map<string, string>,
  users: Readonly<Record<string, WhatsAppMentionUser>>,
): string {
  const text = stripContentControls(content);
  const regex = mentionRegex(lookup);
  let html = '';
  let lastIndex = 0;
  if (regex) {
    for (const match of text.matchAll(regex)) {
      const prefix = match[1] ?? '';
      const matchedName = match[2] ?? '';
      const start = (match.index ?? 0) + prefix.length;
      html += formatted(text.slice(lastIndex, match.index ?? 0)) + escapeHtml(prefix);
      const name = lookup.get(whatsappNameKey(matchedName));
      const user = name ? users[whatsappNameKey(name)] : undefined;
      const mention = match[0].slice(prefix.length);
      html += user ? userMentionHtml(user.userId, user.displayName || matchedName.trim()) : escapeHtml(mention);
      lastIndex = start + mention.length;
    }
  }
  html += formatted(text.slice(lastIndex));
  return convertBroadcastMentions(html.replace(/\n/g, '<br>'));
}

const MEDIA_FILE_NAME = /([A-Za-z0-9 _.'()&+\-[\],]+\.(?:jpg|jpeg|png|gif|webp|mp4|mov|avi|m4v|m4a|aac|ogg|opus|pdf|doc|docx|xls|xlsx|csv|tsv|ppt|pptx|vcf|txt))/iu;
const ATTACHED_MARKER = /<attached:\s*([^>]+)>/giu;
const FILE_DESCRIPTOR_LINE = /^[^\n•·]+[•·][^\n]*$/gmu;
const OMITTED_ATTACHMENT_LINE = /^(?<file>[^\n]+?)\s[•·]\s(?<details>\d+.*\bomitted\b)$/iu;
const BARE_OMITTED_MEDIA = /^(video|image|photo|audio|gif|document|sticker|contact card|media)\s+omitted$|^view once (video|photo|image)$/i;

function omittedAttachmentPlaceholder(content: string, mediaRef: string | null): string {
  const trimmed = stripContentControls(content).trim();
  const bare = BARE_OMITTED_MEDIA.exec(trimmed);
  if (bare) {
    const mediaType = (bare[1] || bare[2] || 'media').toLowerCase();
    const label = mediaType.charAt(0).toUpperCase() + mediaType.slice(1);
    return /^view once/i.test(trimmed) ? `[${label} unavailable — view-once media cannot be exported]` : `[${label} unavailable]`;
  }
  const omittedLine = OMITTED_ATTACHMENT_LINE.exec(trimmed);
  if (omittedLine?.groups?.file) return `[Attachment unavailable: ${omittedLine.groups.file.trim()}]`;
  const fileName = MEDIA_FILE_NAME.exec(trimmed);
  if (fileName?.[1]) return `[Attachment unavailable: ${fileName[1].trim()}]`;
  return mediaRef ? `[Attachment unavailable: ${mediaRef}]` : '[Attachment unavailable]';
}

/**
 * A message's text as imported: omitted media as a placeholder; a media reference's own markup
 * removed when its file was attached, else a placeholder naming the file it lacks.
 */
export function importedWhatsAppText(content: string, mediaRef: string | null, hasAttachment: boolean, isMediaOmitted: boolean): string {
  if (isMediaOmitted) return omittedAttachmentPlaceholder(content, mediaRef);
  if (!mediaRef) return content;
  const userText = content.replace(ATTACHED_MARKER, '').trim().replace(FILE_DESCRIPTOR_LINE, '').trim();
  if (hasAttachment) return userText;
  const missing = `[Attachment unavailable: ${mediaRef}]`;
  return userText ? `${userText}\n\n${missing}` : missing;
}

// ── Message parts ──

const MEDIA_REF = new RegExp(`<attached:\\s*([^>]+)>|${MEDIA_FILE_NAME.source}`, 'iu');
const MEDIA_TOKEN = /\b(?:IMG|VID|AUD|PTT|DOC|STK)-\d{8}-WA\d{4}(?:\.[A-Za-z0-9]+)?\.?\b/iu;
const OMITTED_MEDIA = /<Media omitted>|(?:^|\s)[^\n]+?\s[•·]\s\d+.*\bomitted\b|^(?:video|image|photo|audio|gif|document|sticker|contact card|media)\s+omitted$/iu;
const EDITED_MARKER = /<This message was edited>/iu;

/** The file a message refers to (`<attached: …>`, a file name, or a WhatsApp media token), if any. */
export function whatsappMediaRef(content: string): string | null {
  const match = MEDIA_REF.exec(content);
  if (match) return (match[1] || match[2] || '').trim() || null;
  return MEDIA_TOKEN.exec(content)?.[0].trim() || null;
}

export const isWhatsAppEdited = (content: string): boolean => EDITED_MARKER.test(content);
export const stripWhatsAppEditedMarker = (content: string): string => content.replace(/\s*<This message was edited>/giu, '').trim();
export const isWhatsAppMediaOmitted = (content: string): boolean => OMITTED_MEDIA.test(content);

const SYSTEM_EVENTS = [
  /\bmessages and calls are end-to-end encrypted\b/,
  /\bsecurity code\b/,
  /\bcreated (this )?group\b/,
  /\bchanged the (subject|group name) to\b/,
  /\bchanged this group's icon\b/,
  /\bdeleted this group's icon\b/,
  /\badded you\b/,
  /\badded\b/,
  /\bremoved\b/,
  /\bleft\b/,
  /\bjoined using this group's invite link\b/,
  /\bwere added\b/,
  /\bwas added\b/,
  /\byou were added\b/,
  /\bthis message was deleted\b/,
  /\byou deleted this message\b/,
  /\bmissed (group )?(voice|video) call\b/,
  /\bmade .+ an admin\b/,
  /\bis now an admin\b/,
  /\byou('re| are) now an admin\b/,
  /\byou('re| are) no longer an admin\b/,
  /\bremoved .+ as admin\b/,
  /\bturned on disappearing messages\b/,
  /\bturned off disappearing messages\b/,
  /\bdisappearing messages (was )?turned (on|off)\b/,
  /\bkeep disappearing messages (on|off)\b/,
  /\bchanged (their|your) phone number\b/,
  /\bchanged to a new phone number\b/,
  /\blive location shared\b/,
  /\blive location stopped\b/,
  /\bstarted sharing (their )?live location\b/,
  /\bstopped sharing (their )?live location\b/,
  /\btap to view\b/,
  /\bopened\b.*\bview once\b/,
  /\bonly admins can send messages\b/,
  /\ball members can send messages\b/,
  /\blink (was )?reset\b/,
  /\bgroup link (was )?reset\b/,
];

/** Whether a message's text is one of WhatsApp's own events (joins, admin changes, deletions, …). */
export function isWhatsAppSystemEvent(content: string): boolean {
  const normalized = stripWhatsAppControlChars(content).replace(/\s+/g, ' ').trim().toLowerCase();
  return SYSTEM_EVENTS.some(pattern => pattern.test(normalized));
}

// ── Shared contacts (.vcf) ──

type VcfContact = { fullName: string | null; organization: string | null; title: string | null; phones: string[]; emails: string[] };

function unfoldVcfLines(content: string): string[] {
  const unfolded: string[] = [];
  for (const line of content.replace(/\r\n?/g, '\n').split('\n')) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && unfolded.length > 0) unfolded[unfolded.length - 1] += line.slice(1);
    else unfolded.push(line);
  }
  return unfolded;
}

const decodeVcfValue = (value: string): string => value.replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\').trim();

function parseVcfContacts(content: string): VcfContact[] {
  const contacts: VcfContact[] = [];
  let current: VcfContact | null = null;
  for (const line of unfoldVcfLines(content)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^BEGIN:VCARD$/i.test(trimmed)) {
      current = { fullName: null, organization: null, title: null, phones: [], emails: [] };
      continue;
    }
    if (/^END:VCARD$/i.test(trimmed)) {
      if (current) contacts.push(current);
      current = null;
      continue;
    }
    const separator = trimmed.indexOf(':');
    if (!current || separator === -1) continue;
    const key = trimmed.slice(0, separator).split(';')[0]!.toUpperCase();
    const value = decodeVcfValue(trimmed.slice(separator + 1));
    if (!value) continue;
    if (key === 'FN') current.fullName = value;
    else if (key === 'N' && !current.fullName) current.fullName = value.split(';').map(part => part.trim()).filter(Boolean).join(' ') || null;
    else if (key === 'TEL') current.phones.push(value);
    else if (key === 'EMAIL') current.emails.push(value);
    else if (key === 'ORG') current.organization = value;
    else if (key === 'TITLE') current.title = value;
  }
  return contacts;
}

/** A `.vcf` file's contacts as the text a message shows for them; empty when it holds none. */
export function whatsappContactsText(vcf: string): string {
  return parseVcfContacts(vcf)
    .map(contact => {
      const parts = ['Shared contact'];
      if (contact.fullName) parts.push(`Name: ${contact.fullName}`);
      if (contact.organization) parts.push(`Organization: ${contact.organization}`);
      if (contact.title) parts.push(`Title: ${contact.title}`);
      if (contact.phones.length > 0) parts.push(`Phone: ${contact.phones.join(', ')}`);
      if (contact.emails.length > 0) parts.push(`Email: ${contact.emails.join(', ')}`);
      return parts.join('\n');
    })
    .join('\n\n');
}
