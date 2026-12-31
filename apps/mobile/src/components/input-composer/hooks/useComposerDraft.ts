import { useCallback, useEffect, useLayoutEffect, useRef, type MutableRefObject } from 'react';
import type { ComposerAttachment } from '../input-composer.types';
import {
  composerHtmlToPlainText,
  composerNativeSetValue,
  shouldWriteComposerNativeValue,
} from '../utils/conversation-input.utils';
import {
  zeroDraftAttachmentsToComposerAttachments,
  type ZeroDraftAttachment,
} from '../utils/zero-draft-attachments';
import { prepareDraftComposerContent } from '@/src/utils/prepareEditComposerContent';
import {
  findZeroDraftForComposer,
  forgetDraft,
  getDraft,
  hasDraftFiles,
  isDraftCleared,
  isDraftEdited,
  isDraftEmpty,
  isDraftSynced,
  markDraftSynced,
  setDraft,
  setDraftHasFiles,
  shouldClearLocalDraftForRemoteDelete,
  unmarkDraftSync,
} from '../utils/drafts';
import { getZeroDraftFlushContent } from '../utils/flushComposerDraft';
import type { ComposerSnapshot } from '../input-composer.types';
import { useQuery } from '@/src/hooks/useQuery';
import { queries } from '@/src/zero/queries';

type UseComposerDraftParams = {
  draftId: string;
  channelId: string;
  threadId: string | undefined;
  suppressDraftSync: boolean;
  suppressDraftSyncRef: MutableRefObject<boolean>;
  htmlRef: MutableRefObject<string>;
  textRef: MutableRefObject<string>;
  attachmentsRef: MutableRefObject<ComposerAttachment[]>;
  attachmentCount: number;
  setAttachmentsState: (attachments: ComposerAttachment[]) => void;
  setAlsoSendToChannelState: (enabled: boolean) => void;
  syncInputValue: (value: string) => void;
  syncSendUi: () => void;
  resetComposerAndInput: (
    nextText?: string,
    nextHtml?: string,
    options?: { skipInputSync?: boolean; skipAttachmentReset?: boolean },
  ) => void;
  /**
   * Root's `paintDraftOnMount`. On, the field mounted showing the draft
   * (`initialNativeValue`), and leaving an edit writes the draft back into the
   * field and re-runs the Zero draft sync. Off, the classic restore runs.
   */
  paintDraftOnMount?: boolean;
  /** What the field mounted showing (its `defaultValue`), so the restore does not write it again. */
  initialNativeValue?: string;
};

type UseComposerDraftReturn = {
  restoreDraftComposer: () => void;
  restoreComposerSnapshot: (snapshot: ComposerSnapshot) => void;
  markComposerDraftDirty: () => void;
  /** The draft has files that have not loaded, so sending now would leave them out. */
  isAwaitingDraftFiles: () => boolean;
};

export function useComposerDraft({
  draftId,
  channelId,
  threadId,
  suppressDraftSync,
  suppressDraftSyncRef,
  htmlRef,
  textRef,
  attachmentsRef,
  attachmentCount,
  setAttachmentsState,
  setAlsoSendToChannelState,
  syncInputValue,
  syncSendUi,
  resetComposerAndInput,
  paintDraftOnMount = false,
  initialNativeValue,
}: UseComposerDraftParams): UseComposerDraftReturn {
  const initialNativeValueRef = useRef(initialNativeValue);
  const hydrationSeqRef = useRef(0);
  // The synced draft shown last: its row and text, since another device changes the same row.
  const appliedRemoteRef = useRef<string | null>(null);
  const composerDirtyRef = useRef(false);
  // The clear or send made here has reached the synced draft.
  const clearAppliedRef = useRef(false);
  const [zeroDrafts, zeroDraftsDetails] = useQuery(queries.userDrafts());

  const markComposerDraftDirty = useCallback((): void => {
    composerDirtyRef.current = true;
  }, []);

  const paintNativeValue = useCallback(
    (text: string, html: string, previousNative?: string): string => {
      const nextNative = composerNativeSetValue(text, html);
      if (shouldWriteComposerNativeValue(nextNative, previousNative)) {
        syncInputValue(nextNative);
      }
      return nextNative;
    },
    [syncInputValue],
  );

  const hydrateAndApplyDraftContent = useCallback(
    (
      text: string,
      html: string,
      options?: { persistDraft?: boolean; resetComposer?: boolean },
    ): void => {
      const hydrationSeq = ++hydrationSeqRef.current;

      if (options?.resetComposer !== false) {
        resetComposerAndInput(text, html, { skipInputSync: true, skipAttachmentReset: true });
      } else {
        textRef.current = text;
        htmlRef.current = html;
      }
      const paintedNative = paintNativeValue(text, html);

      void prepareDraftComposerContent(text, html).then(
        ({ text: hydratedText, html: hydratedHtml }) => {
          if (hydrationSeq !== hydrationSeqRef.current) return;
          textRef.current = hydratedText;
          htmlRef.current = hydratedHtml;
          if (options?.persistDraft !== false && !suppressDraftSyncRef.current) {
            setDraft(draftId, { text: hydratedText, html: hydratedHtml });
          }
          paintNativeValue(hydratedText, hydratedHtml, paintedNative);
          syncSendUi();
        },
      );
    },
    [
      draftId,
      htmlRef,
      paintNativeValue,
      resetComposerAndInput,
      suppressDraftSyncRef,
      syncSendUi,
      textRef,
    ],
  );

  const restoreDraftComposer = useCallback((): void => {
    const { text: nextText, html: nextHtml } = getDraft(draftId);
    hydrateAndApplyDraftContent(nextText, nextHtml);
  }, [draftId, hydrateAndApplyDraftContent]);

  const restoreComposerSnapshot = useCallback(
    (snapshot: ComposerSnapshot): void => {
      setAttachmentsState(snapshot.attachments);
      setAlsoSendToChannelState(snapshot.alsoSendToChannel);
      // Append the failed send to whatever the user has typed since. This
      // mirrors dashboard's "restored as draft" behaviour: existing content is
      // kept and the retry candidate is added on top, so nothing is lost even
      // if the user started composing a new message while the send was in
      // flight.
      const currentText = textRef.current;
      const currentHtml = htmlRef.current;
      const mergedText =
        currentText.length > 0 ? `${snapshot.text}\n${currentText}` : snapshot.text;
      const mergedHtml =
        currentHtml.length > 0 && currentHtml !== '<p></p>'
          ? `${snapshot.html}${currentHtml}`
          : snapshot.html;
      hydrateAndApplyDraftContent(mergedText, mergedHtml, {
        persistDraft: false,
        resetComposer: false,
      });
    },
    [htmlRef, hydrateAndApplyDraftContent, setAlsoSendToChannelState, setAttachmentsState, textRef],
  );

  // Restore the thread draft synchronously before paint when leaving edit mode
  // so reply-only UI (e.g. also-send-to-channel) does not flash stale content.
  const wasSuppressedRef = useRef(suppressDraftSync);
  useLayoutEffect(() => {
    const mountedNative = paintDraftOnMount ? initialNativeValueRef.current : undefined;
    initialNativeValueRef.current = undefined;
    const leavingEdit = paintDraftOnMount && wasSuppressedRef.current && !suppressDraftSync;
    wasSuppressedRef.current = suppressDraftSync;
    if (suppressDraftSync) return;
    // Typing in the edit was not typing in the draft, so the synced draft's
    // attachments come back below.
    if (leavingEdit) composerDirtyRef.current = false;

    const hydrationSeq = ++hydrationSeqRef.current;
    const currentDraftId = draftId;
    const { text: nextText, html: nextHtml } = getDraft(currentDraftId);

    resetComposerAndInput(nextText, nextHtml, { skipInputSync: true });
    let paintedNative: string;
    if (leavingEdit) {
      // Leaving an edit, the field still shows the edited message: the draft
      // is written even when empty, since the input keeps its edit defaultValue.
      paintedNative = composerNativeSetValue(nextText, nextHtml);
      syncInputValue(paintedNative);
    } else {
      paintedNative = paintNativeValue(nextText, nextHtml, mountedNative);
    }

    void prepareDraftComposerContent(nextText, nextHtml).then(({ text, html }) => {
      if (hydrationSeq !== hydrationSeqRef.current) return;
      textRef.current = text;
      htmlRef.current = html;
      if (!suppressDraftSyncRef.current && !isDraftEmpty({ text, html })) {
        setDraft(currentDraftId, { text, html });
      }
      paintNativeValue(text, html, paintedNative);
      syncSendUi();
    });
  }, [
    draftId,
    htmlRef,
    paintDraftOnMount,
    paintNativeValue,
    resetComposerAndInput,
    suppressDraftSync,
    suppressDraftSyncRef,
    syncInputValue,
    syncSendUi,
    textRef,
  ]);

  useEffect(() => {
    composerDirtyRef.current = false;
    appliedRemoteRef.current = null;
    clearAppliedRef.current = false;
  }, [draftId]);

  // With `paintDraftOnMount` this runs again as an edit ends, which reset the
  // attachments, so the synced draft's attachments return with its text. Off,
  // it stays a constant and the edit's end does not re-run it.
  const editSuppressesDraftSync = paintDraftOnMount && suppressDraftSync;
  useEffect(() => {
    // The ref covers every edit, a twin edit included.
    if (editSuppressesDraftSync || suppressDraftSyncRef.current || !channelId) return;

    const row = findZeroDraftForComposer(zeroDrafts ?? [], channelId, threadId);
    const localDraft = getDraft(draftId);
    const composerDraft = { text: textRef.current, html: htmlRef.current };
    const localEmpty = isDraftEmpty(localDraft) && isDraftEmpty(composerDraft);
    const remoteAttachments = zeroDraftAttachmentsToComposerAttachments(
      row?.attachments as readonly ZeroDraftAttachment[] | undefined,
    );
    const hasRemoteDraft = Boolean(
      row && (row.content?.trim() || remoteAttachments.length > 0 || row.hasAttachment),
    );

    if (localEmpty && isDraftCleared(draftId)) {
      if (!hasRemoteDraft) {
        clearAppliedRef.current = true;
      } else if (clearAppliedRef.current) {
        // Not the draft cleared here but a new one, started on another device since.
        clearAppliedRef.current = false;
        composerDirtyRef.current = false;
        appliedRemoteRef.current = null;
        forgetDraft(draftId);
      }
    }

    if (hasRemoteDraft && row) {
      if (
        // Text typed before the draft loaded must not leave its files behind.
        (!composerDirtyRef.current || hasDraftFiles(draftId)) &&
        attachmentsRef.current.length === 0 &&
        remoteAttachments.length > 0
      ) {
        setAttachmentsState(remoteAttachments);
        syncSendUi();
      }
      // A file that was still uploading when it was restored may have finished since.
      const finished = attachmentsRef.current.map(attachment =>
        attachment.status === 'failed' && !attachment.localUri
          ? (remoteAttachments.find(
              remote =>
                remote.attachmentId === attachment.attachmentId && remote.status === 'uploaded',
            ) ?? attachment)
          : attachment,
      );
      if (finished.some((attachment, index) => attachment !== attachmentsRef.current[index])) {
        setAttachmentsState(finished);
        syncSendUi();
      }
      if (composerDirtyRef.current) return;
      if (!localEmpty && getZeroDraftFlushContent(draftId) === row.content) {
        markDraftSynced(draftId);
        return;
      }
      // Text the server had is only replaced by what it has now, changed on another device.
      if (!localEmpty && !isDraftSynced(draftId)) return;
      const remoteDraft = `${row.id}:${row.content}`;
      if (appliedRemoteRef.current === remoteDraft) return;
      if (isDraftCleared(draftId) && remoteAttachments.length === 0) return;
      if (isDraftEmpty({ text: '', html: row.content ?? '' })) return;
      appliedRemoteRef.current = remoteDraft;
      hydrateAndApplyDraftContent(composerHtmlToPlainText(row.content), row.content, {
        persistDraft: true,
      });
      // Also over an `edited` left by a clear or send of an earlier run, whose text is gone.
      unmarkDraftSync(draftId);
      markDraftSynced(draftId);
      if (remoteAttachments.length > 0) {
        setAttachmentsState(remoteAttachments);
      }
      return;
    }

    if (
      !shouldClearLocalDraftForRemoteDelete({
        remoteQueryComplete: zeroDraftsDetails.type === 'complete',
        hasRemoteDraft: false,
        composerDirty: composerDirtyRef.current || isDraftEdited(draftId),
        localEmpty,
        hasAppliedRemoteDraft: appliedRemoteRef.current !== null || isDraftSynced(draftId),
      })
    ) {
      return;
    }

    hydrationSeqRef.current += 1;
    appliedRemoteRef.current = null;
    forgetDraft(draftId);
    textRef.current = '';
    htmlRef.current = '';
    resetComposerAndInput('', '', { skipInputSync: true });
    syncInputValue('');
    syncSendUi();
  }, [
    channelId,
    draftId,
    editSuppressesDraftSync,
    hydrateAndApplyDraftContent,
    htmlRef,
    resetComposerAndInput,
    setAttachmentsState,
    suppressDraftSyncRef,
    syncInputValue,
    syncSendUi,
    textRef,
    threadId,
    zeroDrafts,
    zeroDraftsDetails.type,
  ]);

  const areDraftsLoaded = zeroDraftsDetails.type === 'complete';
  const filesDraftIdRef = useRef(draftId);
  // After the effect above, which reads this as the draft loads.
  useEffect(() => {
    // The first count for another draft is still the last one's.
    const isOtherDraft = filesDraftIdRef.current !== draftId;
    filesDraftIdRef.current = draftId;
    if (isOtherDraft || editSuppressesDraftSync || suppressDraftSyncRef.current) return;
    if (attachmentCount > 0) setDraftHasFiles(draftId, true);
    else if (areDraftsLoaded) setDraftHasFiles(draftId, false);
  }, [areDraftsLoaded, attachmentCount, draftId, editSuppressesDraftSync, suppressDraftSyncRef]);

  const isAwaitingDraftFiles = useCallback(
    (): boolean => !areDraftsLoaded && hasDraftFiles(draftId),
    [areDraftsLoaded, draftId],
  );

  return {
    restoreDraftComposer,
    restoreComposerSnapshot,
    markComposerDraftDirty,
    isAwaitingDraftFiles,
  };
}
