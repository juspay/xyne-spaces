import { buildPendingChannelConversation } from '@xyne/shared/messages';

import type { ChatDb } from '../db/open';
import { messageEdit } from '../mutations/rowEdits';
import { pendingOps } from '../ops/store';
import { outboxEntries, type OutboxEntry } from '../outbox/store';
import { mirrorAnswer, upsert } from './known';
import type { DmListRow } from './store';

/**
 * Pages of the DM list query, stored by channel. Live (a server answer), changed rows are written;
 * a page holds only part of the list, so no row is deleted (a DM I left drops out with its
 * status). A cached copy only fills an empty table.
 */
export async function mirrorDmList(
  db: ChatDb,
  rows: readonly DmListRow[],
  isLive: boolean,
): Promise<void> {
  if (rows.length === 0) return;
  const keyed = rows.map(row => ({ id: row.channelId, row }));
  await mirrorAnswer(db, { key: 'dmList', rows, isLive, table: 'channel_stats' }, (exec, batch) =>
    upsert(exec, db, batch, 'channel_stats', keyed, { shape: k => k.row }),
  );
}

type DmConversation = NonNullable<NonNullable<DmListRow['channel']>['conversations']>[number];

// The row's last message as Zero's optimistic mutators leave it: my newer unsent message (built as
// `conversations.send` inserts it), then a pending edit of whichever message that is.
function withPendingLast(
  row: DmListRow,
  unsent: OutboxEntry | undefined,
  edits: ReadonlyMap<string, string>,
): DmListRow {
  const stored = row.channel?.conversations?.[0];
  if (!row.channel) return row;
  const sent = unsent && unsent.timestamp > (stored?.createdAt ?? -Infinity);
  let last = sent ? (buildPendingChannelConversation(unsent) as unknown as DmConversation) : stored;
  const content = last ? edits.get(last.initialMessageId) : undefined;
  if (last && content !== undefined) {
    const scope = `c:${row.channelId}`;
    const copy = { scope, id: last.conversationId, createdAt: last.createdAt, json: '' };
    last = messageEdit(content)({ ...copy, data: last }) as DmConversation;
  }
  if (!last || last === stored) return row;
  const lastActivityAt = sent ? Math.max(row.lastActivityAt, unsent.timestamp) : row.lastActivityAt;
  return { ...row, lastActivityAt, channel: { ...row.channel, conversations: [last] } };
}

/**
 * The DM list with my unconfirmed work laid over it, as V2's optimistic mutators show it: my
 * newest unsent message in a DM that is newer than its stored last message becomes that message
 * and moves the row up (a failed one does not: Zero rolls it back; a thread reply never does, as
 * the chat itself only shows it in the thread), and a pending edit of the last message shows its
 * new text. Once the server's row holds the message it is as new, and wins. Only ever applied when
 * reading: never store what this returns. The same array when nothing is laid over.
 */
export function withPendingDmWork(db: ChatDb, rows: readonly DmListRow[]): readonly DmListRow[] {
  const unsent = new Map<string, OutboxEntry>();
  for (const e of outboxEntries(db)) {
    if (e.kind === 'channel' && e.state !== 'failed') unsent.set(e.channelId, e); // oldest first
  }
  const edits = new Map<string, string>();
  for (const { args } of pendingOps(db)) {
    if (args.kind === 'edit') edits.set(args.messageId, args.content); // the last one ends it
  }
  if (unsent.size === 0 && edits.size === 0) return rows;
  const shown = rows.map(row => withPendingLast(row, unsent.get(row.channelId), edits));
  if (shown.every((row, i) => row === rows[i])) return rows;
  // The stored list's order (`readDmList`): most recent activity, then channelId, first.
  return shown.sort(
    (a, b) =>
      b.lastActivityAt - a.lastActivityAt ||
      (a.channelId < b.channelId ? 1 : a.channelId > b.channelId ? -1 : 0),
  );
}
