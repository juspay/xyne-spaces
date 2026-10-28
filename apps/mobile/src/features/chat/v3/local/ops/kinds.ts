import type { PromiseWithServerResult, Zero } from '@rocicorp/zero';
import { parseReactionsMd } from '@xyne/shared';

import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

import type { Applied, Plan } from '../mutations/patchStored';
import { deletePlan, editPlan, reactionPlan } from '../mutations/plans';

/** What a row mutation does, in the terms of its mutator; enough to redo it after a restart. */
export type OpArgs =
  | { kind: 'edit'; channelId: string; messageId: string; content: string }
  | { kind: 'delete'; channelId: string; messageId: string }
  | {
      kind: 'react';
      channelId?: string;
      messageId: string;
      emojiName: string;
      /** The end state wanted, never a toggle: a resend must not undo itself. */
      action: 'add' | 'remove';
      userId: string;
      timestamp: number;
      /** Fixed at enqueue so a resend names the same rows the first send did. */
      reactionId?: string;
      countId?: string;
    };

/**
 * queued: stored, not handed to Zero (offline, rebuilt client, or waiting its turn on the row).
 * sending: handed to Zero by this run and not answered yet.
 */
export type OpState = 'queued' | 'sending';

export type OpEntry = {
  id: string;
  createdAt: number;
  state: OpState;
  /** Times it was handed to Zero: above 0, the server may already have it. */
  tried: number;
  /** Times it went back to queued after a failure to send; sets how long it waits. */
  retries?: number;
  /** Times Zero's own run of it failed, before anything was sent; capped. */
  clientFails?: number;
  /** Not sent before this time (ms): the backoff after a failure. */
  nextAttemptAt?: number | undefined;
  /** The stored rows its local patch changed, so a rejection can undo it. */
  applied: Applied[];
  args: OpArgs;
};

/** The local patch of an op, rebuilt from its args (a plan is a closure and cannot be stored). */
export const planOf = (args: OpArgs): Plan | null => {
  switch (args.kind) {
    case 'edit':
      return editPlan(args.channelId, args.messageId, args.content);
    case 'delete':
      return deletePlan(args.channelId, args.messageId);
    case 'react':
      return reactionPlan({
        channelId: args.channelId,
        messageId: args.messageId,
        emoji: args.emojiName,
        userId: args.userId,
        action: args.action,
      });
  }
};

export const channelOf = (args: OpArgs): string | null => args.channelId ?? null;

export function mutateOp(zero: Zero, args: OpArgs): PromiseWithServerResult {
  switch (args.kind) {
    case 'edit':
      return zero.mutate(
        mutators.messages.update({ messageId: args.messageId, content: args.content }),
      );
    case 'delete':
      return zero.mutate(mutators.messages.delete({ messageId: args.messageId }));
    case 'react':
      return zero.mutate(
        mutators.messages.react({
          messageId: args.messageId,
          emojiName: args.emojiName,
          action: args.action,
          timestamp: args.timestamp,
          reactionId: args.reactionId,
          countId: args.countId,
        }),
      );
  }
}

/** The part of a server message row the end-state check reads. */
// eslint-disable-next-line @typescript-eslint/naming-convention -- the column's name
export type ServerMessage = { reactions_md?: string | null };

/** Rejects when `work` takes longer than `ms`; the late result is dropped. */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    work.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error as Error);
      },
    );
  });
}

/** How long loading a message into Zero may take before the op waits and tries again. */
export const HYDRATE_MS = 8_000;

/**
 * Zero's store is in memory, and the shared edit and delete mutators read the message from it,
 * throwing when it is not loaded (a throwing client mutator is never pushed). So the message is
 * loaded first. A reaction's mutator does not need the message there.
 */
export async function hydrateFor(zero: Zero, args: OpArgs): Promise<void> {
  if (args.kind === 'react') return;
  await withTimeout(
    zero.run(queries.messagesByIds({ messageIds: [args.messageId] }), { type: 'complete' }),
    HYDRATE_MS,
  );
}

/**
 * Whether the server rows of a message hold the end state of an op that may have been sent
 * before. A reaction insert is not safe to repeat (the first may have landed, and a second insert
 * fails or doubles the reaction), so the server's reactions are read first. Edit and delete are
 * safe to repeat: an edit sets the same content, and deleting a missing message counts as done.
 */
export function serverRowsHave(rows: readonly ServerMessage[], args: OpArgs): boolean {
  if (args.kind !== 'react') return false;
  const row = rows[0];
  if (!row) return false;
  const emoji = decodeURIComponent(args.emojiName);
  const has = parseReactionsMd(row.reactions_md ?? null)[emoji]?.includes(args.userId) ?? false;
  return args.action === 'add' ? has : !has;
}
