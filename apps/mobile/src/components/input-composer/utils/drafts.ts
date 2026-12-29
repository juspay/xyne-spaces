import { stateMachineActor } from '@xyne/shared/machines';
import { getSyncStorage } from '@xyne/shared/platform';
import { stripHtmlTags } from '@/src/utils/htmlText';

/**
 * Thin adapter over the shared draft store in `stateMachineActor`.
 *
 * Previously an in-memory `Map<string, DraftPayload>` that vanished on reload.
 * Now every write flows through the shared state machine, which persists
 * through the platform sync-storage bridge — MMKV on Lotus (see
 * `services/registerSyncStorage.ts`), localStorage on Dashboard. Composers
 * survive an app relaunch.
 *
 * The exported API (getDraft / setDraft / clearDraft) is intentionally
 * unchanged so callers (`useComposerDraft`, `input-composer-root`,
 * `useComposerEditBaseline`, `ChatChannelScreen`)
 * need no edits.
 */
type DraftPayload = {
  text: string;
  html: string;
};

const EMPTY_DRAFT: DraftPayload = { text: '', html: '' };

/** Lookup ids the user emptied in this session so leave-channel flush does not restore Zero. */
const clearedDraftLookupIds = new Set<string>();

export const isDraftEmpty = (draft: { text: string; html: string }): boolean => {
  if (draft.text.trim().length > 0) return false;
  const plain = stripHtmlTags(draft.html.replace(/<br\s*\/?>/gi, ''))
    .replace(/&nbsp;/gi, ' ')
    .trim();
  return plain.length === 0;
};

export const isDraftCleared = (id: string): boolean => clearedDraftLookupIds.has(id);

export const unmarkDraftCleared = (id: string): void => {
  clearedDraftLookupIds.delete(id);
};

/**
 * What is known of a composer's local draft, stored so it outlives the app like the draft does:
 * - `edited`: changed, cleared or sent here, and not saved since. Only these may change the synced
 *   draft on leaving: any other text may be older than another device's.
 * - `synced`: the server had this text, so once its draft is gone it was sent or deleted elsewhere.
 * - nothing: never saved, or no answer from the server yet.
 */
const draftSyncKey = (id: string): string => `xyne-draft-sync:${id}`;

const getDraftSync = (id: string): string | null => getSyncStorage().getItem(draftSyncKey(id));

export const isDraftEdited = (id: string): boolean => getDraftSync(id) === 'edited';

export const isDraftSynced = (id: string): boolean => getDraftSync(id) === 'synced';

export const markDraftEdited = (id: string): void => {
  if (!isDraftEdited(id)) getSyncStorage().setItem(draftSyncKey(id), 'edited');
};

/** Does nothing to a draft edited since: that text is not what the server has. */
export const markDraftSynced = (id: string): void => {
  if (!isDraftEdited(id)) getSyncStorage().setItem(draftSyncKey(id), 'synced');
};

export const unmarkDraftSync = (id: string): void => {
  getSyncStorage().removeItem(draftSyncKey(id));
};

/**
 * Whether a composer's draft had files when last seen. They live only in the synced draft, so while
 * that has not loaded, as when the app opens offline, this is all that says they exist.
 */
const draftFilesKey = (id: string): string => `xyne-draft-files:${id}`;

export const hasDraftFiles = (id: string): boolean =>
  getSyncStorage().getItem(draftFilesKey(id)) !== null;

export const setDraftHasFiles = (id: string, hasFiles: boolean): void => {
  if (hasFiles) getSyncStorage().setItem(draftFilesKey(id), '1');
  else getSyncStorage().removeItem(draftFilesKey(id));
};

/** Drop cached composer text when Zero has no draft and the user has not typed this visit. */
export const shouldClearLocalDraftForRemoteDelete = ({
  remoteQueryComplete,
  hasRemoteDraft,
  composerDirty,
  localEmpty,
  hasAppliedRemoteDraft,
}: {
  remoteQueryComplete: boolean;
  hasRemoteDraft: boolean;
  composerDirty: boolean;
  localEmpty: boolean;
  /** False for text the server never had: local MMKV drafts must survive app kill before Zero flush. */
  hasAppliedRemoteDraft: boolean;
}): boolean =>
  remoteQueryComplete && !hasRemoteDraft && !composerDirty && !localEmpty && hasAppliedRemoteDraft;

/**
 * Keep the Zero row when the composer is empty only if files are still attached.
 * `hasAttachment: true` with an empty `attachments[]` is a ghost flag and must
 * not block delete — otherwise cleared text stays in Drafts.
 */
export const shouldKeepRemoteDraftAfterComposerClear = ({
  composerHasAttachments,
  remoteAttachmentCount,
}: {
  composerHasAttachments: boolean;
  remoteAttachmentCount: number;
}): boolean => composerHasAttachments || remoteAttachmentCount > 0;

/** `channel.markChannelAsViewed` throws if this row is missing or deleted. */
export const canMarkChannelAsViewed = (
  status: { isDeleted?: boolean | null } | null | undefined,
): boolean => status !== null && status !== undefined && status.isDeleted !== true;

export const findZeroDraftForComposer = <
  T extends {
    id?: string;
    channelId: string;
    conversationId: string | null;
    content: string;
    hasAttachment?: boolean | null;
    attachments?: readonly unknown[] | null;
    origin?: string | null;
  },
>(
  rows: readonly T[],
  channelId: string,
  threadId: string | undefined,
): T | undefined => {
  const isComposerDraft = (row: T): boolean =>
    row.origin === null || row.origin === undefined || row.origin === 'user';
  if (threadId) {
    return rows.find(
      row => isComposerDraft(row) && row.channelId === channelId && row.conversationId === threadId,
    );
  }
  return rows.find(
    row => isComposerDraft(row) && row.channelId === channelId && !row.conversationId,
  );
};

export const getDraft = (id: string): DraftPayload => {
  const stored = stateMachineActor.getSnapshot().context.drafts[id];
  if (!stored) return EMPTY_DRAFT;
  return { text: stored.text, html: stored.html };
};

export const getDraftFlushContent = (lookupId: string, fallback = ''): string => {
  if (clearedDraftLookupIds.has(lookupId)) return '';
  const draft = getDraft(lookupId);
  if (isDraftEmpty(draft)) return fallback;
  if (!isDraftEmpty({ text: '', html: draft.html })) return draft.html;
  return draft.text;
};

export const setDraft = (id: string, draft: DraftPayload): void => {
  if (isDraftEmpty(draft)) {
    clearedDraftLookupIds.add(id);
    stateMachineActor.send({ type: 'REMOVE_DRAFT', lookupId: id });
    return;
  }
  clearedDraftLookupIds.delete(id);
  stateMachineActor.send({
    type: 'SAVE_DRAFT',
    lookupId: id,
    text: draft.text,
    html: draft.html,
  });
};

export const clearDraft = (id: string): void => {
  clearedDraftLookupIds.add(id);
  stateMachineActor.send({ type: 'REMOVE_DRAFT', lookupId: id });
};

/** Puts one person's drafts in place of another's. */
export const replaceDrafts = (drafts: Record<string, DraftPayload>): void => {
  Object.keys(stateMachineActor.getSnapshot().context.drafts).forEach(clearDraft);
  clearedDraftLookupIds.clear();
  Object.entries(drafts).forEach(([id, draft]) => setDraft(id, draft));
};

/** Drops a draft with what is noted about it, not as "cleared by the user" (clearDraft). */
export const discardDraft = (id: string): void => {
  stateMachineActor.send({ type: 'REMOVE_DRAFT', lookupId: id });
  unmarkDraftSync(id);
  setDraftHasFiles(id, false);
};

/**
 * The new-DM drawer's box saves under a one-off id (a UUID) that nothing opens again, as there is no
 * chat yet. Every other box's id is a chat's or thread's (cuid, with `:threadId`), never a UUID.
 */
const NEW_DM_DRAFT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const isNewDmDraftId = (id: string): boolean => NEW_DM_DRAFT_ID.test(id);

/** Text typed in a new DM and never sent, left by a drawer the app closed without its own cleanup. */
export const discardNewDmDrafts = (): void => {
  Object.keys(stateMachineActor.getSnapshot().context.drafts)
    .filter(isNewDmDraftId)
    .forEach(discardDraft);
};

/** Text typed here that the server does not have yet. */
export const hasUnsavedDraft = (id: string): boolean =>
  isDraftEdited(id) && !isDraftEmpty(getDraft(id));

/** Takes over a draft the server has, unless newer text typed here still waits to be saved. */
export const adoptSyncedDraft = (id: string, draft: DraftPayload): void => {
  if (hasUnsavedDraft(id)) return;
  unmarkDraftSync(id);
  setDraft(id, draft);
  markDraftSynced(id);
};

/** Drops a draft that was sent or deleted outside its composer, so the next one to sync in shows. */
export const forgetDraft = (id: string): void => {
  clearDraft(id);
  unmarkDraftCleared(id);
  unmarkDraftSync(id);
};

/** Production `draftMessages.delete` only accepts origin `user` or null. Twin throws. */
export const isRemoteUserComposerDraft = (row: {
  id?: string | null;
  origin?: string | null;
}): boolean => {
  const id = row.id?.trim();
  if (!id) return false;
  return row.origin === null || row.origin === undefined || row.origin === 'user';
};

const claimedRemoteDraftDeletes = new Set<string>();

/**
 * Returns the Zero draft id to delete at most once. A second delete for the
 * same id throws `Draft not found` on the production server.
 */
export const claimRemoteUserDraftDelete = (row: {
  id?: string | null;
  origin?: string | null;
}): string | undefined => {
  if (!isRemoteUserComposerDraft(row)) return undefined;
  const id = row.id?.trim() ?? '';
  if (!id || claimedRemoteDraftDeletes.has(id)) return undefined;
  claimedRemoteDraftDeletes.add(id);
  return id;
};
