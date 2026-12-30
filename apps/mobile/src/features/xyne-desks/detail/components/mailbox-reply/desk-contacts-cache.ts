import type { DeskContact } from './mailbox-reply.suggestions';

/** A desk's contacts, kept for a while so the reply box suggests them at once. No other imports, so sign-out can clear it. */
export const deskContactsCache = new Map<string, { at: number; contacts: DeskContact[] }>();

/** A desk's contacts belong to the account and workspace being left. */
export function clearDeskContactsCache(): void {
  deskContactsCache.clear();
}
