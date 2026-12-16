import { useCallback, useMemo } from 'react';
import { Alert } from 'react-native';

import { useChatV3OnMount } from '@/src/features/chat/v3/flag';
import { currentChatDb } from '@/src/features/chat/v3/local/chatDb';
import { useStoredDrafts, useStoredScheduled } from '@/src/features/chat/v3/local/directory/drafts';
import { enqueueOp, QUIET } from '@/src/features/chat/v3/local/ops/enqueue';
import { useQuery } from '@/src/hooks/useQuery';
import { useReportListOpen } from '@/src/observability/logging/hooks/lists/useReportListOpen';
import { queries } from '@/src/zero/queries';

import type { DelayedMessageRow, DraftMessageRow } from './drafts-sent-utils';

const alertOnFail = (title: string): { onFail: () => void } => ({
  onFail: (): void => Alert.alert(title, 'The change could not be saved and was undone.'),
});

const mustBeFuture = (scheduledFor: number): void => {
  if (scheduledFor <= Date.now()) throw new Error('Scheduled time must be in the future');
};

/**
 * Chat V3's draft and scheduled actions: each a queued op, shown at once (offline too) and sent
 * when connected. Each returns false with V3 off or no database open, and the caller does as V2.
 */
export type LocalDraftActions = {
  sendDraft: (draft: DraftMessageRow) => boolean;
  deleteDraft: (remoteId: string) => boolean;
  sendNow: (row: DelayedMessageRow) => boolean;
  cancel: (row: DelayedMessageRow) => boolean;
  /** Throws, as the mutator does, for a time not in the future. */
  schedule: (draft: DraftMessageRow, scheduledFor: number) => boolean;
  reschedule: (row: DelayedMessageRow, scheduledFor: number) => boolean;
};

/**
 * The Drafts and Scheduled lists. Under Chat V3 (read once per mount) they are the ones stored in
 * SQLite (Zero's settled answers are written there), shown at once and offline, with my pending
 * ops laid over them. With V3 off it is V2's two queries, plus the `lotus_list_open` baseline.
 */
export function useDraftLists(
  userId: string,
  workspaceId: string | null | undefined,
): {
  rawDrafts: readonly DraftMessageRow[] | undefined;
  rawScheduled: readonly DelayedMessageRow[] | undefined;
  local: LocalDraftActions;
} {
  const draftsQuery = queries.userDrafts();
  const scheduledQuery = queries.userDelayedMessages();
  const [zeroDrafts, draftsDetails] = useQuery(draftsQuery);
  const [zeroScheduled, scheduledDetails] = useQuery(scheduledQuery);
  const isV3 = useChatV3OnMount();
  const owner = { userId, workspaceId };
  const drafts = useStoredDrafts(isV3, owner, draftsQuery, {
    rows: draftsDetails.type === 'complete' ? zeroDrafts : undefined,
    isLive: true,
  });
  const scheduled = useStoredScheduled(isV3, owner, scheduledQuery, {
    rows: scheduledDetails.type === 'complete' ? zeroScheduled : undefined,
    isLive: true,
  });
  const rawDrafts = (drafts?.rows ?? zeroDrafts) as readonly DraftMessageRow[] | undefined;
  const rawScheduled = scheduled?.rows ?? zeroScheduled;
  useReportListOpen('drafts', drafts?.source ?? 'zero', rawDrafts?.length ?? 0);
  useReportListOpen('scheduled', scheduled?.source ?? 'zero', rawScheduled?.length ?? 0);

  const dbOf = useCallback(() => (isV3 ? currentChatDb() : null), [isV3]);
  const local = useMemo((): LocalDraftActions => {
    const run = (
      make: () => Parameters<typeof enqueueOp>[1],
      on: Parameters<typeof enqueueOp>[2],
    ): boolean => {
      const db = dbOf();
      if (db) enqueueOp(db, make(), on);
      return !!db;
    };
    const timestamp = (): number => Date.now();
    return {
      sendDraft: draft =>
        run(
          () => ({ kind: 'draftSend', id: draft.id, timestamp: timestamp() }),
          alertOnFail('Send failed'),
        ),
      deleteDraft: id => run(() => ({ kind: 'draftDelete', id }), QUIET),
      sendNow: row =>
        run(
          () => ({ kind: 'scheduledSendNow', id: row.id, timestamp: timestamp() }),
          alertOnFail('Send failed'),
        ),
      cancel: row =>
        run(() => ({ kind: 'scheduledCancel', id: row.id, timestamp: timestamp() }), QUIET),
      schedule: (draft, scheduledFor): boolean => {
        if (!dbOf()) return false;
        mustBeFuture(scheduledFor);
        return run(
          () => ({
            kind: 'scheduledCreate',
            id: draft.id,
            channelId: draft.channelId,
            ...(draft.conversationId ? { conversationId: draft.conversationId } : {}),
            content: draft.content,
            scheduledFor,
            timestamp: timestamp(),
            hasAttachment: !!(draft.hasAttachment || draft.attachments?.length),
          }),
          alertOnFail('Could not schedule message'),
        );
      },
      reschedule: (row, scheduledFor): boolean => {
        if (!dbOf()) return false;
        mustBeFuture(scheduledFor);
        return run(
          () => ({ kind: 'scheduledReschedule', id: row.id, scheduledFor, timestamp: timestamp() }),
          alertOnFail('Could not reschedule message'),
        );
      },
    };
  }, [dbOf]);

  return { rawDrafts, rawScheduled, local };
}
