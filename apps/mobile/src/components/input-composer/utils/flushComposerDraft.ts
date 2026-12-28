import type { PromiseWithServerResult } from '@rocicorp/zero';

import { buildComposerContentForSend } from '@/src/utils/prepareComposerContentForSend';

import {
  forgetDraft,
  getDraft,
  getDraftFlushContent,
  hasUnsavedDraft,
  isDraftCleared,
  isDraftEdited,
  isDraftEmpty,
  isDraftSynced,
  markDraftEdited,
  markDraftSynced,
  unmarkDraftCleared,
  unmarkDraftSync,
} from './drafts';

/** Local composer HTML → dashboard/Zero draft HTML (custom emoji imgs, unicode, mentions). */
export const getZeroDraftFlushContent = (lookupId: string, fallback = ''): string => {
  const flushed = getDraftFlushContent(lookupId, fallback);
  const draft = getDraft(lookupId);
  if (isDraftEmpty(draft)) return flushed;
  return buildComposerContentForSend(draft.text, draft.html) ?? flushed;
};

/**
 * The draft to save as a chat is left, '' to delete it, or undefined to leave the synced one as
 * it is: it was not changed here, so it may be newer than the text here.
 */
export const getLeaveDraftContent = (lookupId: string, remote: string): string | undefined => {
  const content = getZeroDraftFlushContent(lookupId);
  if (isDraftEdited(lookupId)) {
    // Cleared or sent before the app was last closed: a synced draft may be a new one.
    return content || isDraftCleared(lookupId) ? content : undefined;
  }
  // Synced once and gone now: it was sent or deleted elsewhere, and must not come back.
  if (remote || isDraftSynced(lookupId)) return undefined;
  // Never saved, so it still has to be.
  return content || undefined;
};

/**
 * Settles a draft once the server has it. Until then it stays marked as edited, so a save that
 * fails, or is lost as the app is killed, is made again on the next visit.
 */
export const settleSavedDraft = (
  lookupId: string,
  content: string,
  mutation: PromiseWithServerResult,
): void => {
  markDraftEdited(lookupId);
  void mutation.server
    .then(result => {
      // Changed again since: that text still has to be saved.
      if (result.type === 'error' || getZeroDraftFlushContent(lookupId) !== content) return;
      unmarkDraftSync(lookupId);
      unmarkDraftCleared(lookupId);
      if (content) markDraftSynced(lookupId);
    })
    .catch(() => undefined);
};

/**
 * Drops the local copy of a draft sent or scheduled outside its composer, unless it holds newer
 * text. The same text can still be marked unsaved, when the server's answer never arrived.
 */
export const forgetSentDraft = (lookupId: string, sentContent: string): void => {
  if (hasUnsavedDraft(lookupId) && getZeroDraftFlushContent(lookupId) !== sentContent) return;
  forgetDraft(lookupId);
};
