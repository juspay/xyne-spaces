import { deskDraftSavedAt, isDeskDraftOld } from '@/src/services/draftRetention';
import { deleteKeys, getJson, setJson } from '@/src/services/localStorage';

import type { MailboxRecipient } from './mailbox-reply.utils';

export type MailboxComposeDraftSnapshot = {
  subject: string;
  bodyHtml: string;
  bodyText: string;
  to: MailboxRecipient[];
  cc: MailboxRecipient[];
  bcc: MailboxRecipient[];
  /** When its content last changed. Dropped 5 days after (see draftRetention). */
  savedAt?: number;
};

function composeDraftKey(userId: string, channelId: string): string {
  return `mailbox-compose-draft:${userId}:${channelId}`;
}

export function loadMailboxComposeDraft(
  userId: string,
  channelId: string,
): MailboxComposeDraftSnapshot | null {
  const key = channelId.trim();
  if (!userId || !key) return null;
  const draftKey = composeDraftKey(userId, key);
  const draft = getJson<MailboxComposeDraftSnapshot>(draftKey);
  if (draft && isDeskDraftOld(draft.savedAt)) {
    deleteKeys([draftKey]);
    return null;
  }
  if (draft) return draft;

  // Older builds saved one draft per desk without its author. Whoever opens the desk
  // first keeps it, so an update never loses a draft.
  const legacyKey = `mailbox-compose-draft:${key}`;
  const legacyDraft = getJson<MailboxComposeDraftSnapshot>(legacyKey);
  if (legacyDraft) {
    saveMailboxComposeDraft(userId, key, legacyDraft);
    deleteKeys([legacyKey]);
  }
  return legacyDraft;
}

export function saveMailboxComposeDraft(
  userId: string,
  channelId: string,
  draft: MailboxComposeDraftSnapshot,
): void {
  const key = channelId.trim();
  if (!userId || !key) return;
  const draftKey = composeDraftKey(userId, key);
  const previous = getJson<MailboxComposeDraftSnapshot>(draftKey);
  setJson(draftKey, { ...draft, savedAt: deskDraftSavedAt(previous, draft) });
}

export function clearMailboxComposeDraft(userId: string, channelId: string): void {
  const key = channelId.trim();
  if (!userId || !key) return;
  deleteKeys([composeDraftKey(userId, key)]);
}
