import { isRecord, parseJsonRecord } from './json-record';

/**
 * A system event's line (Figma Widgets "System messages"): who did it reads
 * stronger than what they did. "Meera joined · 10:04 am" is "Meera" strong,
 * " joined" and " · 10:04 am" quiet.
 */
export type SystemEventSegment = { text: string; strong: boolean };

/**
 * The people a system message names, from its metadata: the `participants` a
 * join, add or remove notice carries and the admin who added or removed them
 * (see the backend's system messages). Empty for a notice that names no one,
 * or metadata that is not JSON.
 */
export function systemEventNames(rawMetadata: string | null | undefined): string[] {
  const metadata = parseJsonRecord(rawMetadata);
  if (!metadata) return [];
  return [...participantNames(metadata), ...namesIn([metadata['adminUserName']])];
}

function participantNames(metadata: Record<string, unknown>): string[] {
  const participants: unknown = metadata['participants'];
  return Array.isArray(participants)
    ? namesIn(
        participants.map((participant: unknown) =>
          isRecord(participant) ? participant['userName'] : undefined,
        ),
      )
    : [];
}

function namesIn(values: readonly unknown[]): string[] {
  return values.flatMap(name => (typeof name === 'string' && name.trim() ? [name.trim()] : []));
}

const PARTICIPANT_OPERATIONS = [
  'participants_joined',
  'participants_added',
  'participants_removed',
] as const;

type ParticipantOperation = (typeof PARTICIPANT_OPERATIONS)[number];

/** The join, add or remove a system message's metadata records, or null for any other notice. */
export function participantOperation(
  rawMetadata: string | null | undefined,
): ParticipantOperation | null {
  return operationOf(parseJsonRecord(rawMetadata));
}

function operationOf(metadata: Record<string, unknown> | null): ParticipantOperation | null {
  const operation = metadata?.['operationType'];
  return PARTICIPANT_OPERATIONS.find(known => known === operation) ?? null;
}

/** "A", "A and B", or "A, B and N others": the names strong, the joins quiet (Figma). */
function peopleSegments(names: readonly string[]): SystemEventSegment[] {
  const [first = '', second, ...rest] = names;
  if (second === undefined) return [{ text: first, strong: true }];
  const last =
    rest.length === 0 ? second : `${rest.length} ${rest.length === 1 ? 'other' : 'others'}`;
  return [
    { text: first, strong: true },
    ...(rest.length === 0
      ? []
      : [
          { text: ', ', strong: false },
          { text: second, strong: true },
        ]),
    { text: ' and ', strong: false },
    { text: last, strong: true },
  ];
}

/**
 * The words of a grouped system line (Figma Widgets "System messages"):
 * "Meera, Ravi and 2 others joined", "Kunal added Vikram, Priya and 2
 * others". `rawMetadatas` are the grouped messages' metadata, oldest first.
 * Null when there is nothing to fold: one message naming at most two people
 * keeps its own line, as do notices of different kinds or without names.
 */
export function groupedEventSegments(
  rawMetadatas: readonly (string | null | undefined)[],
): SystemEventSegment[] | null {
  const records = rawMetadatas.map(parseJsonRecord);
  const operation = operationOf(records[0] ?? null);
  if (!operation || records.some(record => operationOf(record) !== operation)) return null;
  const names = [...new Set(records.flatMap(record => (record ? participantNames(record) : [])))];
  // One person (even joining twice) or one message naming two keeps its own lines.
  if (names.length < 2 || (records.length === 1 && names.length === 2)) return null;
  const verb = operation.slice('participants_'.length);
  if (operation === 'participants_joined') {
    return [...peopleSegments(names), { text: ` ${verb}`, strong: false }];
  }
  const [admin] = namesIn([records[0]?.['adminUserName']]);
  if (!admin) return null;
  return [
    { text: admin, strong: true },
    { text: ` ${verb} `, strong: false },
    ...peopleSegments(names),
  ];
}

/**
 * How a row in a run of grouped notices draws: the first draws the group, the
 * rest nothing. A run holding the message an open lands on stays ungrouped,
 * so that message has its own line for the list to scroll to and light.
 */
export function runRowRole(
  index: number,
  conversationIds: readonly string[],
  targetConversationId: string | undefined,
): 'group' | 'hidden' | 'single' {
  if (targetConversationId !== undefined && conversationIds.includes(targetConversationId)) {
    return 'single';
  }
  return index === 0 ? 'group' : 'hidden';
}

const LETTER = /\p{L}/u;

/** Whether the code point ending just before `index` is a letter. */
function letterEndsAt(text: string, index: number): boolean {
  if (index <= 0) return false;
  const last = text.charCodeAt(index - 1);
  const isLowSurrogate = last >= 0xdc00 && last <= 0xdfff;
  const start = isLowSurrogate && index >= 2 ? index - 2 : index - 1;
  return LETTER.test(String.fromCodePoint(text.codePointAt(start) ?? last));
}

/** Whether the code point starting at `index` is a letter. */
function letterStartsAt(text: string, index: number): boolean {
  const codePoint = text.codePointAt(index);
  return codePoint !== undefined && LETTER.test(String.fromCodePoint(codePoint));
}

/** Whether `name` stands at `index` as whole words, not inside a longer one ("Ann" in "Annie"). */
function nameStandsAt(text: string, name: string, index: number): boolean {
  return (
    text.startsWith(name, index) &&
    !letterEndsAt(text, index) &&
    !letterStartsAt(text, index + name.length)
  );
}

/**
 * The event's words split so each of `names` it contains as whole words is
 * strong, then " · time" quiet at the end. Longer names are matched first, so
 * "Priya Raghavan" is not cut at "Priya"; matching is exact, as the backend
 * writes the names it was given.
 */
export function systemEventSegments(
  content: string,
  names: readonly string[],
  timeLabel: string,
): SystemEventSegment[] {
  const text = content.trim();
  const sorted = [...new Set(names.filter(Boolean))].sort((a, b) => b.length - a.length);
  const segments: SystemEventSegment[] = [];
  let quiet = '';
  let index = 0;
  while (index < text.length) {
    const name = sorted.find(candidate => nameStandsAt(text, candidate, index));
    if (name) {
      if (quiet) segments.push({ text: quiet, strong: false });
      quiet = '';
      segments.push({ text: name, strong: true });
      index += name.length;
    } else {
      quiet += text[index];
      index += 1;
    }
  }
  if (timeLabel) quiet += ` · ${timeLabel}`;
  if (quiet) segments.push({ text: quiet, strong: false });
  return segments;
}
