import type { PromiseWithServerResult, Zero } from '@rocicorp/zero';

import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

/**
 * My Drafts & Sent and Calls changes, each its mutator's args (fields marked "not sent" are only
 * for showing it before the server answers). Ops on one draft or scheduled message reach the
 * server in the order made. A sent draft goes through its mutator, not the outbox: the server
 * builds the message from the draft (with its attachments), as in V2.
 */
export type ShortcutOpArgs =
  | { kind: 'draftSend'; id: string; timestamp: number }
  | { kind: 'draftDelete'; id: string }
  | { kind: 'scheduledSendNow'; id: string; timestamp: number }
  | { kind: 'scheduledCancel'; id: string; timestamp: number }
  | { kind: 'scheduledReschedule'; id: string; scheduledFor: number; timestamp: number }
  | {
      kind: 'scheduledCreate';
      id: string;
      channelId: string;
      conversationId?: string;
      content: string;
      scheduledFor: number;
      timestamp: number;
      /** Not sent. */
      hasAttachment: boolean;
    }
  // The Calls tab's mark-as-read of my missed calls; its mutator only sets `isRead`.
  | { kind: 'missedCallsRead'; timestamp: number };

const KINDS = new Set([
  'draftSend',
  'draftDelete',
  'scheduledSendNow',
  'scheduledCancel',
  'scheduledReschedule',
  'scheduledCreate',
  'missedCallsRead',
]);
export const isShortcutOp = (args: { kind: string }): args is ShortcutOpArgs =>
  KINDS.has(args.kind);

export const isDraftOp = (args: { kind: string }): boolean =>
  args.kind === 'draftSend' || args.kind === 'draftDelete';

export const shortcutRowOf = (args: ShortcutOpArgs): string => {
  if (args.kind === 'missedCallsRead') return 'missedCalls';
  return isDraftOp(args) ? `draft:${args.id}` : `scheduled:${args.id}`;
};

export function mutateShortcutOp(zero: Zero, args: ShortcutOpArgs): PromiseWithServerResult {
  switch (args.kind) {
    case 'draftSend':
      return zero.mutate(mutators.draftMessages.send({ id: args.id, timestamp: args.timestamp }));
    case 'draftDelete':
      return zero.mutate(mutators.draftMessages.delete({ id: args.id }));
    case 'scheduledSendNow':
      return zero.mutate(
        mutators.delayedMessages.sendNow({ id: args.id, timestamp: args.timestamp }),
      );
    case 'scheduledCancel':
      return zero.mutate(
        mutators.delayedMessages.cancel({ id: args.id, timestamp: args.timestamp }),
      );
    case 'scheduledReschedule': {
      const { id, scheduledFor, timestamp } = args;
      return zero.mutate(mutators.delayedMessages.reschedule({ id, scheduledFor, timestamp }));
    }
    case 'scheduledCreate': {
      const { kind: _kind, hasAttachment: _shown, ...sent } = args;
      return zero.mutate(mutators.delayedMessages.create(sent));
    }
    case 'missedCallsRead':
      return zero.mutate(mutators.activities.markMissedCallsAsRead({}));
  }
}

/** The rows each mutator reads, loaded into Zero before it runs (see `hydrateFor`). */
export function shortcutReads(zero: Zero, args: ShortcutOpArgs): Promise<unknown>[] {
  const complete = { type: 'complete' } as const;
  switch (args.kind) {
    case 'draftSend':
    case 'draftDelete':
      return [zero.run(queries.userDrafts(), complete)];
    case 'scheduledCreate': {
      const { channelId } = args;
      return [
        zero.run(queries.userDrafts(), complete), // the channel's draft and its attachments
        zero.run(queries.getChannelById({ channelId }), complete),
        zero.run(queries.channelParticipants({ channelId }), complete),
      ];
    }
    case 'missedCallsRead':
      return [zero.run(queries.userUnreadActivities(), complete)];
    default:
      return [zero.run(queries.userDelayedMessages(), complete)];
  }
}

/** The server query whose answer `serverShortcutsHave` reads (missed calls: see `serverHas`). */
export const shortcutServerQuery = (
  args: ShortcutOpArgs,
): { query: { queryName: string }; args: unknown } =>
  isDraftOp(args) ? queries.userDrafts() : queries.userDelayedMessages();

/**
 * Whether the server's drafts (draft ops) or pending scheduled messages (the others) hold the end
 * state of an op sent before: a sent or deleted draft is gone, a sent or cancelled message is no
 * longer pending, a rescheduled one has its time (or is not pending: nothing left to change), and
 * a created one is pending. One sent and then sent on by the scheduler meanwhile is not seen;
 * its resend is then turned away.
 */
export function serverShortcutsHave(
  rows: readonly { id: string; scheduledFor?: unknown }[],
  args: ShortcutOpArgs,
): boolean {
  const row = rows.find(r => r.id === ('id' in args ? args.id : ''));
  switch (args.kind) {
    case 'scheduledCreate':
      return !!row;
    case 'scheduledReschedule':
      return !row || row.scheduledFor === args.scheduledFor;
    case 'missedCallsRead':
      return false;
    default:
      return !row;
  }
}
