import type { ActivityLike } from '@/src/features/activity/domain/activityTypes';
import { executeFallbackQueries } from '@/src/services/zeroFallbackClient';
import { queries } from '@/src/zero/queries';

import { coversActivity } from '../directory/activities';

import {
  serverRowHas,
  serverRowsHave,
  withTimeout,
  type OpArgs,
  type ServerMessage,
  type ServerRow,
} from './kinds';
import { isMemberOp, serverMembersHave } from './memberOps';
import { isShortcutOp, serverShortcutsHave, shortcutServerQuery } from './shortcutOps';
import { isSidebarOp, serverSectionsHave } from './sidebarOps';

const SERVER_READ_MS = 8_000;

/** The server's answer to one query, as rows (a `.one()` query answers a row or nothing). */
async function readServer(request: {
  query: { queryName: string };
  args: unknown;
}): Promise<unknown[]> {
  const { results } = await withTimeout(
    executeFallbackQueries([{ name: request.query.queryName, args: request.args }]),
    SERVER_READ_MS,
  );
  const data = results[0]?.data;
  if (data === undefined) throw new Error('no answer from the server');
  return Array.isArray(data) ? (data as unknown[]) : data === null ? [] : [data];
}

/**
 * Whether the server already holds the end state of an op that may have been sent before (see
 * `serverRowsHave`). Read from the server itself, not Zero's view: that one replays the
 * optimistic mutations and would say yes to the op's own change. Throws when the server cannot be
 * asked; the op then waits and tries again.
 */
export async function serverHas(args: OpArgs): Promise<boolean> {
  if (isSidebarOp(args)) {
    if (args.kind === 'move' || args.kind === 'groupPreference') return false;
    const sections = await readServer(queries.userChannelSections({}));
    return serverSectionsHave(sections as { id: string }[], args);
  }
  if (isShortcutOp(args) && args.kind !== 'missedCallsRead') {
    const rows = await readServer(shortcutServerQuery(args));
    return serverShortcutsHave(rows as { id: string; scheduledFor?: unknown }[], args);
  }
  if (isMemberOp(args)) {
    const { channelId } = args;
    const members = await readServer(queries.channelParticipants({ channelId }));
    return serverMembersHave(members as { userId: string; role?: unknown }[], args);
  }
  switch (args.kind) {
    case 'react':
      return serverRowsHave(
        (await readServer(
          queries.messagesByIds({ messageIds: [args.messageId] }),
        )) as ServerMessage[],
        args,
      );
    case 'pin':
      return serverRowHas(
        (
          await readServer(queries.getConversationById({ conversationId: args.conversationId }))
        )[0] as ServerRow | undefined,
        args,
      );
    case 'read':
    case 'unread':
    case 'star':
    case 'close':
      return serverRowHas(
        (await readServer(queries.getChannelUserStatus({ channelId: args.channelId })))[0] as
          ServerRow | undefined,
        args,
      );
    case 'activityRead':
    case 'activitiesRead':
    case 'missedCallsRead':
      // Done once no unread activity it covers is left (a later one is not the op's).
      return !((await readServer(queries.userUnreadActivities())) as ActivityLike[]).some(row =>
        coversActivity(row, args),
      );
    default:
      return false;
  }
}
