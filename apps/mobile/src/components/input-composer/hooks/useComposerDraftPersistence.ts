import { useCallback, useEffect, useLayoutEffect, useRef, type MutableRefObject } from 'react';
import { AppState } from 'react-native';

import { useQuery } from '@/src/hooks/useQuery';
import { useZero } from '@/src/hooks/useZero';
import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

import type { ComposerAttachment } from '../input-composer.types';
import { useLatestRef } from '../utils/use-latest-ref';
import {
  clearDraft,
  findZeroDraftForComposer,
  isDraftEmpty,
  markDraftEdited,
  setDraft,
  shouldKeepRemoteDraftAfterComposerClear,
  unmarkDraftCleared,
  unmarkDraftSync,
  claimRemoteUserDraftDelete,
} from '../utils/drafts';
import {
  composerHtmlHasNativeBody,
  composerNativeSetValue,
} from '../utils/conversation-input.utils';

const DRAFT_PERSIST_DELAY_MS = 400;

type UseComposerDraftPersistenceParams = {
  draftId: string;
  channelId: string;
  threadId: string | undefined;
  suppressDraftSyncRef: MutableRefObject<boolean>;
  textRef: MutableRefObject<string>;
  htmlRef: MutableRefObject<string>;
  attachmentsRef: MutableRefObject<ComposerAttachment[]>;
  /** The draft the user has changed in this mount, if any. */
  editedDraftIdRef: MutableRefObject<string | null>;
  onUserEdit?: () => void;
};

type UseComposerDraftPersistenceReturn = {
  scheduleDraftPersist: () => void;
  flushDraftPersist: () => void;
  clearPersistedDraft: () => void;
};

/**
 * Owns draft writes for a mounted composer. Text and HTML update synchronously
 * in refs; persistence waits for an idle or lifecycle boundary.
 */
export function useComposerDraftPersistence({
  draftId,
  channelId,
  threadId,
  suppressDraftSyncRef,
  textRef,
  htmlRef,
  attachmentsRef,
  editedDraftIdRef,
  onUserEdit,
}: UseComposerDraftPersistenceParams): UseComposerDraftPersistenceReturn {
  const zero = useZero();
  const [zeroDrafts] = useQuery(queries.userDrafts());
  // Read at flush time through refs: `useZero` returns a new proxy each render and the drafts
  // query updates while the user types, so as dependencies they rebuilt this callback, and every
  // composer handler built on it, per keystroke.
  const zeroRef = useLatestRef(zero);
  const zeroDraftsRef = useLatestRef(zeroDrafts);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasPendingWriteRef = useRef(false);

  const flushDraftPersist = useCallback((): void => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (!hasPendingWriteRef.current) return;

    hasPendingWriteRef.current = false;
    const text = textRef.current;
    const html = htmlRef.current;
    const nextDraft = {
      text,
      html: composerHtmlHasNativeBody(html) ? html : composerNativeSetValue(text, ''),
    };
    // The field reports itself empty as text is written in; only the user can clear a draft.
    if (isDraftEmpty(nextDraft) && editedDraftIdRef.current !== draftId) return;
    setDraft(draftId, nextDraft);

    if (!isDraftEmpty(nextDraft) || suppressDraftSyncRef.current || !channelId) return;

    const row = findZeroDraftForComposer(zeroDraftsRef.current ?? [], channelId, threadId);
    if (
      shouldKeepRemoteDraftAfterComposerClear({
        composerHasAttachments: attachmentsRef.current.length > 0,
        remoteAttachmentCount: row?.attachments?.length ?? 0,
      })
    ) {
      unmarkDraftCleared(draftId);
      // Saving empty text leaves a draft with files as it is, so its text is emptied here.
      if (row && !isDraftEmpty({ text: '', html: row.content })) {
        void zeroRef.current.mutate(
          mutators.draftMessages.edit({ id: row.id, content: '<p></p>', timestamp: Date.now() }),
        );
      }
      return;
    }
    if (!row) return;
    const remoteId = claimRemoteUserDraftDelete(row);
    if (!remoteId) return;
    void zeroRef.current.mutate(mutators.draftMessages.delete({ id: remoteId }));
  }, [
    attachmentsRef,
    channelId,
    draftId,
    editedDraftIdRef,
    htmlRef,
    suppressDraftSyncRef,
    textRef,
    threadId,
    zeroDraftsRef,
    zeroRef,
  ]);

  const scheduleDraftPersist = useCallback((): void => {
    if (suppressDraftSyncRef.current) return;

    onUserEdit?.();
    hasPendingWriteRef.current = true;
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(flushDraftPersist, DRAFT_PERSIST_DELAY_MS);
  }, [flushDraftPersist, onUserEdit, suppressDraftSyncRef]);

  const clearPersistedDraft = useCallback((): void => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    hasPendingWriteRef.current = false;
    clearDraft(draftId);
    if (findZeroDraftForComposer(zeroDraftsRef.current ?? [], channelId, threadId)) {
      markDraftEdited(draftId);
      return;
    }
    // Nothing synced to delete on leaving, so a draft that syncs in later is a new one.
    unmarkDraftSync(draftId);
    unmarkDraftCleared(draftId);
  }, [channelId, draftId, threadId, zeroDraftsRef]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', nextAppState => {
      if (nextAppState === 'background' || nextAppState === 'inactive') {
        flushDraftPersist();
      }
    });

    return (): void => {
      subscription.remove();
    };
  }, [flushDraftPersist]);

  // Before any passive cleanup: the screen saves the draft in one as it is left.
  useLayoutEffect(() => flushDraftPersist, [flushDraftPersist]);

  return { scheduleDraftPersist, flushDraftPersist, clearPersistedDraft };
}
