import { schema } from '@xyne/shared';

type Relationships = Record<string, Record<string, readonly { destSchema: string }[]>>;
type Columns = Record<string, { type: string; optional?: boolean; customType?: unknown }>;
type Source = { tables: unknown; relationships: unknown };

/**
 * The Zero tables whose rows SQLite keeps as JSON, with the relationships stored inside them: a
 * channel row is a `conversations` row with its initial message's parts, a thread row a
 * `messages` row with its parts, the directory keeps each status row with its channel, and the DM
 * list each `channel_stats` row with its channel and that channel's latest conversation, and the
 * activities each row with what the feed shows of it (a message with its conversation and
 * attachments, a canvas with its SDLC artifact, …) and, from the unread set, its channel. My
 * sidebar sections and preference row are stored as they are, and so are my thread participant
 * rows (the Threads list); a thread's preview is a `conversations` row with its messages. The
 * list queries' answers (`query_rows`) are links with who they are shared with, attachments,
 * pinned conversations with their initial and parent message, ticket and authors, bookmarks, and
 * a message with its conversation and attachments.
 */
export const ROOTS: readonly (readonly [table: string, relationships: readonly string[]])[] = [
  [
    'conversations',
    [
      ...['initialMessageAttachments', 'initialMessageNudgeCounts', 'messages'],
      // Pinned conversations (`query_rows`).
      ...['initialMessage', 'parentMessage', 'ticket', 'participants'],
    ],
  ],
  ['messages', ['attachments', 'nudgeCounts', 'conversation']],
  ['channel_user_status', ['channel']],
  ['channels', ['channelStats', 'conversations']],
  ['channel_stats', ['channel']],
  ['users', []],
  ['channel_participants', []],
  ['activities', ['message', 'reaction', 'canvas', 'savedView', 'call', 'ticket', 'channel']],
  ['canvases', ['sdlcArtifact']],
  ['channel_sections', []],
  ['user_preferences', []],
  ['conversation_participants', []],
  ['links', ['sharedWith']],
  ['message_attachments', []],
  ['bookmarks', []],
];

/**
 * The shape of the stored rows: for each stored table its columns (`name:type`, `?` when
 * optional), and for each stored relationship (`root.name`) the tables it reaches. A relationship
 * missing from the schema reaches none, so a rename shows up as a change.
 */
export function rowFormatOf(source: Source, roots: typeof ROOTS = ROOTS): Record<string, string[]> {
  const tables = source.tables as Record<string, { columns: Columns } | undefined>;
  const relationships = source.relationships as Relationships;
  const format: Record<string, string[]> = {};
  const stored = new Set<string>();
  for (const [root, names] of roots) {
    stored.add(root);
    for (const name of names) {
      const hops = relationships[root]?.[name] ?? [];
      format[`${root}.${name}`] = hops.map(hop => hop.destSchema);
      hops.forEach(hop => stored.add(hop.destSchema));
    }
  }
  for (const table of stored) {
    const columns = tables[table]?.columns ?? {};
    format[table] = Object.entries(columns)
      .map(([name, c]) => `${name}:${c.type}${c.optional ? '?' : ''}:${String(c.customType ?? '')}`)
      .sort();
  }
  return format;
}

/**
 * True when rows stored in `stored` still read right under `current`: every stored column is
 * still there with the same type, and the same relationships reach the same tables. An added
 * column is fine (old rows only lack it until fetched again); anything else is not.
 */
export function readsAs(stored: string | undefined, current: string): boolean {
  if (stored === current) return true;
  if (!stored) return false;
  let before: Record<string, string[]>;
  try {
    before = JSON.parse(stored) as Record<string, string[]>;
  } catch {
    return false;
  }
  const after = JSON.parse(current) as Record<string, string[]>;
  // A relationship this build newly stores is missing from every old row.
  const added = Object.keys(after).some(key => key.includes('.') && !(key in before));
  return (
    !added &&
    Object.entries(before).every(([key, entries]) => {
      const now = after[key];
      if (!now) return false;
      if (key.includes('.')) return entries.join() === now.join();
      const has = new Set(now);
      return entries.every(entry => has.has(entry));
    })
  );
}

let current: string | null = null;

/** This build's row format, as stored in the file. */
export const rowFormat = (): string => (current ??= JSON.stringify(rowFormatOf(schema)));
