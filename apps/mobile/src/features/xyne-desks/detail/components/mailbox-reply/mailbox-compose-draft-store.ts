import { deleteKeys, getJson, setJson } from '@/src/services/localStorage';

import type { MailboxRecipient } from './mailbox-reply.utils';

export type MailboxComposeDraftSnapshot = {
  subject: string;
  bodyHtml: string;
  bodyText: string;
  to: MailboxRecipient[];
  cc: MailboxRecipient[];
  bcc: MailboxRecipient[];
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
  const draft = getJson<MailboxComposeDraftSnapshot>(composeDraftKey(userId, key));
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
  setJson(composeDraftKey(userId, key), draft);
}

export function clearMailboxComposeDraft(userId: string, channelId: string): void {
  const key = channelId.trim();
  if (!userId || !key) return;
  deleteKeys([composeDraftKey(userId, key)]);
}
