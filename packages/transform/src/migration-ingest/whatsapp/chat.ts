import { z } from 'zod';
import { defineIngestParser, type IngestFact, type IngestRecord } from '@xyne/spec';
import { textHash } from '../../extract.js';
import { collectShortcodeNames } from '../../utils/customEmoji.js';
import {
  findWhatsAppMentions,
  findWhatsAppParticipantMentions,
  isWhatsAppEdited,
  isWhatsAppMediaOmitted,
  isWhatsAppPhoneNumber,
  isWhatsAppSystemEvent,
  normalizeWhatsAppName,
  stripWhatsAppControlChars,
  stripWhatsAppEditedMarker,
  whatsappMediaLookupText,
  whatsappMediaRef,
  whatsappMentionLookup,
  whatsappNameKey,
} from './content.js';

/** Value names of a `whatsappChat` message record. */
export const whatsappChatValue = {
  /** The message's text (its edited marker removed), rendered by `whatsappImportedMessage`. */
  body: 'body',
  /** The file the message refers to, as it names it: for the placeholder of a file not attached. */
  mediaRef: 'mediaRef',
  /** A sender that is a phone number, kept encrypted (its `senderKey` fact identifies it). */
  sender: 'sender',
} as const;

/** The facts of a `whatsappChat` message record (`kind: 'message'`). */
export type WhatsAppMessageFacts = {
  kind: 'message';
  /** 1-based, in file order, counting every message (system ones too), as the import's ids do. */
  seq: number;
  /** The date as written (`[first, second, year]`): which of the first two is the day is the chat's `dayFirst`. */
  date: [number, number, number];
  time: [number, number, number];
  /** The sender's name, or null for a system message or a sender that is a phone number. */
  sender: string | null;
  /** The sender's keyed hash (by name key), or null for a system message. */
  senderKey: string | null;
  phoneSender: boolean;
  system: boolean;
  edited: boolean;
  omitted: boolean;
  /** The keyed hash of the referenced file's lookup text, matched against the stored files' keys. */
  mediaKey: string | null;
  /** Mapped names mentioned anywhere (full names): people the import must resolve. */
  participants: string[];
  /** Mapped names mentioned as rendered mentions: whom the message mentions. */
  mentions: string[];
  /** The workspace's custom emojis the message uses. */
  emojiNames: string[];
};

/** The closing record of a chat (`kind: 'summary'`): which way its dates read. */
export type WhatsAppChatSummaryFacts = { kind: 'summary'; dayFirst: boolean };

const MESSAGE_PATTERNS = [
  /^(?<date>\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}),\s(?<time>\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AaPp]\.?[Mm]\.?)?)\s-\s(?<sender>[^:]+?):\s(?<content>.*)$/u,
  /^(?<date>\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}),\s(?<time>\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AaPp]\.?[Mm]\.?)?)\s-\s(?<content>.*)$/u,
  /^\[(?<date>\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}),\s(?<time>\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AaPp]\.?[Mm]\.?)?)\]\s(?<sender>[^:]+?):\s(?<content>.*)$/u,
  /^\[(?<date>\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}),\s(?<time>\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AaPp]\.?[Mm]\.?)?)\]\s(?<content>.*)$/u,
];

/**
 * The most a message's text or an unfinished line grows to before it is cut: a chat that is not a
 * WhatsApp export (or a pathological message) cannot make the state a piece carries grow without
 * bound. WhatsApp messages stay far below it.
 */
const PENDING_MAX = 1_000_000;
const FACT_TEXT_MAX = 512;

type Pending = { date: [number, number, number]; time: [number, number, number]; sender: string | null; content: string };

/** What a chat read in pieces carries from one piece to the next. */
type ChatState = {
  dayFirst: boolean | null;
  seq: number;
  /** The text after the piece's last line break: the start of a line the next piece ends. */
  line: string;
  current: Pending | null;
};

const contextSchema = z.object({
  /** The names of the import's name → email mapping: which mentions it can resolve. */
  mentionNames: z.array(z.string()).default([]),
  /** The workspace's custom emoji names: which of them a message uses is a fact. */
  customEmojiNames: z.array(z.string()).default([]),
});

export type WhatsAppChatContext = z.input<typeof contextSchema>;

/** A piece of a chat read in pieces (the encryption service builds it from a run of a stored file's chunks). */
type ChatPiece = { text: string; state: string | null; final: boolean };

function pieceOf(input: unknown): ChatPiece {
  if (typeof input === 'string') return { text: input, state: null, final: true };
  const piece = (input ?? {}) as { text?: unknown; state?: unknown; final?: unknown };
  if (typeof piece.text !== 'string') throw new Error('whatsappChat takes the chat text, or a piece of it as { text, state, final }');
  return { text: piece.text, state: typeof piece.state === 'string' ? piece.state : null, final: piece.final === true };
}

function stateOf(raw: string | null): ChatState {
  if (!raw) return { dayFirst: null, seq: 0, line: '', current: null };
  const state = JSON.parse(raw) as ChatState;
  if (typeof state?.seq !== 'number' || typeof state.line !== 'string') throw new Error('whatsappChat: invalid state');
  return state;
}

function timeParts(rawTime: string): [number, number, number] {
  const trimmed = rawTime.trim().replace(/\./g, '');
  // A meridiem only after a space, as before: "10:30PM" never parsed, so such a line is not a
  // message start, and messages imported earlier keep their ids.
  const meridiem = trimmed.match(/\s([AaPp][Mm])$/);
  const [h, m, s] = (meridiem ? trimmed.slice(0, -meridiem[0].length) : trimmed).split(':');
  let hours = Number(h);
  if (meridiem) {
    const pm = meridiem[1]!.toLowerCase() === 'pm';
    if (pm && hours < 12) hours += 12;
    if (!pm && hours === 12) hours = 0;
  }
  return [hours, Number(m || '0'), Number(s || '0')];
}

function dateParts(rawDate: string): [number, number, number] {
  const [p1, p2, p3] = rawDate.split(/[/.-]/).map(Number);
  return [p1!, p2!, p3! < 100 ? 2000 + p3! : p3!];
}

/** Whether a line's date settles which part is the day: a first part over 12 must be the day, a second over 12 the month's partner. */
function dateOrder(line: string): boolean | null {
  for (const pattern of MESSAGE_PATTERNS) {
    const date = pattern.exec(line)?.groups?.date;
    if (!date) continue;
    const [p1, p2] = dateParts(date);
    if (p1 > 12) return true;
    if (p2 > 12) return false;
  }
  return null;
}

function messageStart(line: string): Pending | null {
  for (const pattern of MESSAGE_PATTERNS) {
    const groups = pattern.exec(line)?.groups;
    if (!groups) continue;
    const date = dateParts(groups.date!);
    const time = timeParts(groups.time!);
    if ([...date, ...time].some(Number.isNaN)) continue;
    return { date, time, sender: typeof groups.sender === 'string' ? normalizeWhatsAppName(groups.sender) : null, content: groups.content || '' };
  }
  return null;
}

const short = (value: string | null): string | null => (value !== null && [...value].length <= FACT_TEXT_MAX ? value : null);

/**
 * A WhatsApp chat export (`_chat.txt`), whole or one piece at a time (`{ text, state, final }`:
 * the state the previous piece returned, and whether this piece ends the file). One record per
 * message, in file order, and on the last piece a `summary` record (whether its dates are
 * day-first, as the first date that settles it says; day-first when none does). A piece that is
 * not the last returns the state the next one needs.
 *
 * `facts` (`WhatsAppMessageFacts`): when and who (a sender that is a phone number only as its
 * keyed hash), the message's kind, the file it refers to as a keyed hash, the mapped names it
 * mentions and the custom emojis it uses. `values`: its text, the file name it refers to, and a
 * phone-number sender; none has a column, so all come back encrypted.
 */
export const whatsappChatParser = defineIngestParser({
  name: 'whatsappChat',
  context: contextSchema,
  parse: (input, context) => {
    const piece = pieceOf(input);
    const state = stateOf(piece.state);
    const lookup = whatsappMentionLookup(context.mentionNames);
    const customEmojiNames = new Set(context.customEmojiNames);
    const items: IngestRecord[] = [];

    const flush = (): void => {
      const current = state.current;
      state.current = null;
      if (!current) return;
      const content = current.content.trim();
      if (!content) return;
      state.seq += 1;
      const edited = isWhatsAppEdited(content);
      const body = edited ? stripWhatsAppEditedMarker(content) : content;
      const omitted = isWhatsAppMediaOmitted(body);
      const system = current.sender === null || isWhatsAppSystemEvent(body);
      const sender = system ? null : current.sender;
      const phoneSender = sender !== null && isWhatsAppPhoneNumber(sender);
      const mediaRef = omitted ? null : whatsappMediaRef(body);
      const values: Record<string, string> = { [whatsappChatValue.body]: body };
      if (mediaRef) values[whatsappChatValue.mediaRef] = mediaRef;
      if (phoneSender) values[whatsappChatValue.sender] = sender!;
      const facts: WhatsAppMessageFacts = {
        kind: 'message',
        seq: state.seq,
        date: current.date,
        time: current.time,
        sender: phoneSender ? null : short(sender),
        senderKey: sender ? textHash(whatsappNameKey(sender)) : null,
        phoneSender,
        system,
        edited,
        omitted,
        mediaKey: mediaRef ? textHash(whatsappMediaLookupText(mediaRef)) : null,
        participants: system ? [] : findWhatsAppParticipantMentions(body, context.mentionNames),
        mentions: findWhatsAppMentions(body, lookup),
        emojiNames: customEmojiNames.size ? collectShortcodeNames(body).filter(name => customEmojiNames.has(name)) : [],
      };
      items.push({ facts: facts as unknown as Record<string, IngestFact>, values });
    };

    const readLine = (rawLine: string): void => {
      const line = stripWhatsAppControlChars(rawLine);
      if (state.dayFirst === null) state.dayFirst = dateOrder(line);
      const start = messageStart(line);
      if (start) {
        flush();
        state.current = start;
        return;
      }
      if (!state.current) return;
      state.current.content = state.current.content ? `${state.current.content}\n${rawLine}` : rawLine;
      if (state.current.content.length > PENDING_MAX) {
        const { date, time, sender } = state.current;
        flush();
        state.current = { date, time, sender, content: '' };
      }
    };

    const text = (state.line + piece.text).replace(/\r\n/g, '\n');
    const end = piece.final ? text.length : text.lastIndexOf('\n');
    const complete = end >= 0 ? text.slice(0, end) : '';
    state.line = end >= 0 ? text.slice(end + 1) : text;
    if (end >= 0) complete.split('\n').forEach(readLine);
    if (!piece.final && state.line.length > PENDING_MAX) {
      readLine(state.line);
      state.line = '';
    }

    if (piece.final) {
      flush();
      const summary: WhatsAppChatSummaryFacts = { kind: 'summary', dayFirst: state.dayFirst ?? true };
      items.push({ facts: summary, values: {} });
      return { items };
    }
    return { items, state: JSON.stringify(state) };
  },
});
