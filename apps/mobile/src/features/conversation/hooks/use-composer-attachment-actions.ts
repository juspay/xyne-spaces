import { useCallback, useRef } from 'react';
import { Alert } from 'react-native';

import { useDraftAttachments } from '@/src/hooks/useDraftAttachments';
import {
  useChatInputActions,
  useChatInputComposerState,
  useChatInputConversation,
} from '@/src/components/input-composer';
import type { ComposerAttachment } from '@/src/components/input-composer/input-composer.types';
import { ingestComposerAttachments } from '@/src/components/input-composer/utils/pasteComposerAttachments';
import { useLatestRef } from '@/src/components/input-composer/utils/use-latest-ref';

type ComposerAttachmentActions = {
  /**
   * Drops the chip at once and deletes the draft upload; puts it back if the delete fails.
   * A failed chip has no upload to delete, so it is not put back, offline included.
   */
  remove: (attachmentId: string) => void;
  /** Uploads a failed chip again through the same draft upload a new pick goes through. */
  retry: (attachmentId: string) => void;
};

/**
 * What the typing bar's attachment tiles can do, as the classic chips do it.
 * The actions read the tiles through a ref, so they stay the same functions
 * as tiles come and go and memoised tiles need not re-render.
 */
export const useComposerAttachmentActions = (): ComposerAttachmentActions => {
  const { conversationId, threadId } = useChatInputConversation();
  const { attachments } = useChatInputComposerState();
  const attachmentsRef = useLatestRef(attachments);
  const { setAttachments, beginAttachmentMutation, endAttachmentMutation } = useChatInputActions();
  const {
    addAttachments: uploadDraftAttachments,
    discardFailedAttachment,
    removeAttachment: deleteDraftAttachment,
  } = useDraftAttachments();
  // A second tap lands before the chip re-renders as uploading, so the id is held here meanwhile.
  const retryingRef = useRef(new Set<string>());

  const remove = useCallback(
    (attachmentId: string): void => {
      const removedAttachment = attachmentsRef.current.find(
        item => item.attachmentId === attachmentId,
      );
      if (!removedAttachment || retryingRef.current.has(attachmentId)) return;

      setAttachments(prev => prev.filter(item => item.attachmentId !== attachmentId));
      if (removedAttachment.status === 'failed') {
        discardFailedAttachment(attachmentId);
        return;
      }
      beginAttachmentMutation();

      void (async (): Promise<void> => {
        try {
          const isDeleted = await deleteDraftAttachment(attachmentId);
          if (!isDeleted) {
            setAttachments(prev =>
              prev.some(item => item.attachmentId === removedAttachment.attachmentId)
                ? prev
                : [...prev, removedAttachment],
            );
            Alert.alert('Failed to remove attachment', 'Please try removing the attachment again.');
          }
        } finally {
          endAttachmentMutation();
        }
      })();
    },
    [
      attachmentsRef,
      beginAttachmentMutation,
      deleteDraftAttachment,
      discardFailedAttachment,
      endAttachmentMutation,
      setAttachments,
    ],
  );

  const retry = useCallback(
    (attachmentId: string): void => {
      const current = attachmentsRef.current;
      const failed = current.find(item => item.attachmentId === attachmentId);
      if (failed?.status !== 'failed' || retryingRef.current.has(attachmentId)) return;
      if (!failed.localUri) {
        // Restored from the draft after the app was closed mid-upload: the file is not at hand.
        Alert.alert('Upload didn’t finish', 'Remove this file and add it again.');
        return;
      }
      retryingRef.current.add(attachmentId);
      // A failed upload already dropped its draft row, so the same chip goes up again as new.
      const { error: _error, ...rest } = failed;
      const again: ComposerAttachment = { ...rest, status: 'local' };

      void ingestComposerAttachments({
        newAttachments: [again],
        existingAttachments: current.filter(item => item.attachmentId !== attachmentId),
        setAttachments,
        uploadDraftAttachments,
        conversationId,
        threadId: threadId ?? null,
      })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : 'Unable to upload attachment';
          Alert.alert('Attachment unavailable', message);
        })
        .finally(() => retryingRef.current.delete(attachmentId));
    },
    [attachmentsRef, conversationId, setAttachments, threadId, uploadDraftAttachments],
  );

  return { remove, retry };
};
