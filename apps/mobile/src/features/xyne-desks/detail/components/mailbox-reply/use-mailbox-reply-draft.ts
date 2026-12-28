import { useCallback, useEffect, useRef } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import 'react-native-get-random-values';
import { v4 as uuidv4 } from 'uuid';

import { useAuth } from '@/src/contexts/AuthContext';
import { useZero } from '@/src/hooks/useZero';
import { awaitMutation } from '@/src/zero/awaitMutation';
import { mutators } from '@/src/zero/mutators';

import {
  clearMailboxComposeDraft,
  loadMailboxComposeDraft,
  saveMailboxComposeDraft,
  type MailboxComposeDraftSnapshot,
} from './mailbox-compose-draft-store';
import type { MailboxComposerMode } from './mailbox-reply';
import { hasMeaningfulBody } from './mailbox-reply.send';
import type { MailboxRecipient } from './mailbox-reply.utils';

const DRAFT_DEBOUNCE_MS = 800;

type UseMailboxReplyDraftArgs = {
  composerMode: MailboxComposerMode;
  channelId?: string | undefined;
  conversationId?: string | null | undefined;
  draftId?: string | null | undefined;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  recipients: {
    to: MailboxRecipient[];
    cc: MailboxRecipient[];
    bcc: MailboxRecipient[];
  };
  /** Undefined until the files saved with the draft are known. */
  attachmentIds: readonly string[] | undefined;
  isSending: boolean;
};

function hasPersistableDraftContent(
  bodyHtml: string,
  bodyText: string,
  attachmentIds: readonly string[] | undefined,
): boolean {
  if (attachmentIds && attachmentIds.length > 0) return true;
  return Boolean(hasMeaningfulBody(bodyHtml) || bodyText.trim());
}

function hasPersistableComposeDraft(
  subject: string,
  bodyHtml: string,
  bodyText: string,
  recipients: UseMailboxReplyDraftArgs['recipients'],
  attachmentIds: readonly string[] | undefined,
): boolean {
  if (hasPersistableDraftContent(bodyHtml, bodyText, attachmentIds)) return true;
  if (subject.trim()) return true;
  return recipients.to.length > 0 || recipients.cc.length > 0 || recipients.bcc.length > 0;
}

export function useMailboxReplyDraft({
  composerMode,
  channelId,
  conversationId,
  draftId,
  subject,
  bodyHtml,
  bodyText,
  recipients,
  attachmentIds,
  isSending,
}: UseMailboxReplyDraftArgs): {
  markDraftEdited: () => void;
  flushDraft: () => Promise<void>;
  clearDraft: () => Promise<void>;
} {
  const zero = useZero();
  const userId = useAuth().user?.user_id ?? '';
  const draftIdRef = useRef(draftId?.trim() || uuidv4());
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isEditedRef = useRef(false);
  // Whether a saved draft is behind this composer, so that emptying it may delete that draft.
  const hasSavedDraftRef = useRef(Boolean(bodyHtml));
  // Holds zero too: useZero returns a new proxy each render, which would re-arm the autosave.
  const latestRef = useRef({
    zero,
    composerMode,
    channelId,
    conversationId,
    subject,
    bodyHtml,
    bodyText,
    recipients,
    attachmentIds,
    isSending,
  });

  latestRef.current = {
    zero,
    composerMode,
    channelId,
    conversationId,
    subject,
    bodyHtml,
    bodyText,
    recipients,
    attachmentIds,
    isSending,
  };

  useEffect(() => {
    if (draftId?.trim()) {
      draftIdRef.current = draftId.trim();
    }
  }, [draftId]);

  const markDraftEdited = useCallback((): void => {
    isEditedRef.current = true;
  }, []);

  const persistReplyDraft = useCallback(async (): Promise<void> => {
    const snapshot = latestRef.current;
    if (!isEditedRef.current) return;
    const normalizedChannelId = snapshot.channelId?.trim() ?? '';
    const normalizedConversationId = snapshot.conversationId?.trim() ?? '';
    if (!normalizedChannelId || !normalizedConversationId) return;

    if (!hasPersistableDraftContent(snapshot.bodyHtml, snapshot.bodyText, snapshot.attachmentIds)) {
      if (!hasSavedDraftRef.current) return;
      if (snapshot.attachmentIds) {
        await awaitMutation(
          snapshot.zero.mutate(
            mutators.emailDraft.delete({ conversationId: normalizedConversationId }),
          ),
        );
        return;
      }
    }

    hasSavedDraftRef.current = true;
    await awaitMutation(
      snapshot.zero.mutate(
        mutators.emailDraft.upsert({
          id: draftIdRef.current,
          conversationId: normalizedConversationId,
          channelId: normalizedChannelId,
          draftContent: snapshot.bodyHtml,
          ...(snapshot.attachmentIds && { attachmentIds: [...snapshot.attachmentIds] }),
          updatedAt: Date.now(),
        }),
      ),
    );
  }, []);

  const persistComposeDraft = useCallback((): void => {
    const snapshot = latestRef.current;
    const normalizedChannelId = snapshot.channelId?.trim() ?? '';
    if (!normalizedChannelId) return;

    if (
      !hasPersistableComposeDraft(
        snapshot.subject,
        snapshot.bodyHtml,
        snapshot.bodyText,
        snapshot.recipients,
        snapshot.attachmentIds,
      )
    ) {
      clearMailboxComposeDraft(userId, normalizedChannelId);
      return;
    }

    const payload: MailboxComposeDraftSnapshot = {
      subject: snapshot.subject,
      bodyHtml: snapshot.bodyHtml,
      bodyText: snapshot.bodyText,
      to: [...snapshot.recipients.to],
      cc: [...snapshot.recipients.cc],
      bcc: [...snapshot.recipients.bcc],
    };
    saveMailboxComposeDraft(userId, normalizedChannelId, payload);
  }, [userId]);

  const flushDraft = useCallback(async (): Promise<void> => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (latestRef.current.isSending) return;

    if (latestRef.current.composerMode === 'compose') {
      persistComposeDraft();
      return;
    }

    await persistReplyDraft();
  }, [persistComposeDraft, persistReplyDraft]);

  const clearDraft = useCallback(async (): Promise<void> => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    if (latestRef.current.composerMode === 'compose') {
      const normalizedChannelId = latestRef.current.channelId?.trim() ?? '';
      if (normalizedChannelId) clearMailboxComposeDraft(userId, normalizedChannelId);
      return;
    }

    const normalizedConversationId = latestRef.current.conversationId?.trim() ?? '';
    if (!normalizedConversationId) return;

    await awaitMutation(
      latestRef.current.zero.mutate(
        mutators.emailDraft.delete({ conversationId: normalizedConversationId }),
      ),
    );
  }, [userId]);

  useEffect(() => {
    if (attachmentIds && attachmentIds.length > 0) hasSavedDraftRef.current = true;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    // A write after the send would bring the sent text back as a draft.
    if (isSending) return;

    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      if (latestRef.current.isSending) return;
      if (latestRef.current.composerMode === 'compose') {
        persistComposeDraft();
        return;
      }
      void persistReplyDraft().catch(() => undefined);
    }, DRAFT_DEBOUNCE_MS);

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [
    composerMode,
    channelId,
    conversationId,
    subject,
    bodyHtml,
    bodyText,
    recipients.to,
    recipients.cc,
    recipients.bcc,
    attachmentIds,
    isSending,
    persistComposeDraft,
    persistReplyDraft,
  ]);

  useEffect(() => {
    const handleAppState = (nextState: AppStateStatus): void => {
      if (nextState === 'background' || nextState === 'inactive') {
        void flushDraft().catch(() => undefined);
      }
    };

    const subscription = AppState.addEventListener('change', handleAppState);
    return () => {
      subscription.remove();
    };
  }, [flushDraft]);

  return { markDraftEdited, flushDraft, clearDraft };
}

export { loadMailboxComposeDraft };
