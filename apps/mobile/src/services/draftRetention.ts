import { deleteKeys, getJson, getString, lotusStorage, setJson, setString } from './localStorage';

/**
 * Drafts kept on the phone are dropped 5 days after they were last changed: chat drafts and desk
 * replies, for every person who has used the phone, signed in or not. Unsent messages are kept.
 */
export const DRAFT_MAX_AGE_MS = 5 * 24 * 60 * 60 * 1000;

/** The key the shared store keeps a person's chat drafts under, as `<email>:` + this. */
export const CHAT_DRAFTS_KEY = 'channel-draft-message';
/** What is noted about one chat draft, beside it under the same person. */
const CHAT_DRAFT_SIDE_KEYS = ['xyne-draft-sync:', 'xyne-draft-files:'];
/** Desk replies, `mailbox-compose-draft:<userId>:<channelId>` (older builds: no user id). */
export const DESK_DRAFT_PREFIX = 'mailbox-compose-draft:';

type ChatDraft = { html?: unknown; text?: unknown; updatedAt?: unknown };

const isOld = (savedAt: number, now: number): boolean => now - savedAt > DRAFT_MAX_AGE_MS;

function parseObject<T>(raw: string | null): Record<string, T> | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, T>)
      : null;
  } catch {
    return null;
  }
}

/**
 * The shared store gives a draft the time it is saved. Loading a person's drafts at sign-in saves
 * them all again, which would make every one look new: a draft whose text has not changed keeps
 * the time it already had.
 */
export function keepChatDraftTimes(previous: string | null, next: string): string {
  const before = parseObject<ChatDraft>(previous);
  const after = parseObject<ChatDraft>(next);
  if (!before || !after) return next;
  let changed = false;
  for (const [id, draft] of Object.entries(after)) {
    const old = before[id];
    if (
      draft &&
      old &&
      typeof old.updatedAt === 'number' &&
      old.html === draft.html &&
      old.text === draft.text &&
      old.updatedAt !== draft.updatedAt
    ) {
      after[id] = { ...draft, updatedAt: old.updatedAt };
      changed = true;
    }
  }
  return changed ? JSON.stringify(after) : next;
}

function pruneChatDrafts(key: string, now: number): void {
  const owner = key.slice(0, -CHAT_DRAFTS_KEY.length);
  const drafts = parseObject<ChatDraft>(getString(key));
  if (!drafts) return;
  const dropped: string[] = [];
  let changed = false;
  for (const [id, draft] of Object.entries(drafts)) {
    if (!draft || typeof draft.updatedAt !== 'number') {
      // Saved before drafts had a time: the 5 days start now.
      if (draft) drafts[id] = { ...draft, updatedAt: now };
      changed = true;
    } else if (isOld(draft.updatedAt, now)) {
      delete drafts[id];
      dropped.push(id);
      changed = true;
    }
  }
  if (!changed) return;
  setString(key, JSON.stringify(drafts));
  deleteKeys(dropped.flatMap(id => CHAT_DRAFT_SIDE_KEYS.map(side => `${owner}${side}${id}`)));
}

type DeskDraft = { savedAt?: unknown };

function pruneDeskDraft(key: string, now: number): void {
  const draft = getJson<DeskDraft>(key);
  if (!draft || typeof draft !== 'object') return;
  if (typeof draft.savedAt !== 'number') setJson(key, { ...draft, savedAt: now });
  else if (isOld(draft.savedAt, now)) deleteKeys([key]);
}

/** Drops every draft on the phone older than 5 days. */
export function pruneOldDrafts(now: number = Date.now()): void {
  for (const key of lotusStorage.getAllKeys()) {
    try {
      if (key.endsWith(`:${CHAT_DRAFTS_KEY}`)) pruneChatDrafts(key, now);
      else if (key.startsWith(DESK_DRAFT_PREFIX)) pruneDeskDraft(key, now);
    } catch {
      // One unreadable draft must not stop the others, or the app starting.
    }
  }
}

/** A desk reply's time: kept while its content is unchanged, so a save on open does not renew it. */
export function deskDraftSavedAt(
  previous: { savedAt?: unknown } | null,
  next: object,
  now: number = Date.now(),
): number {
  if (!previous || typeof previous.savedAt !== 'number') return now;
  const { savedAt: _previousTime, ...before } = previous;
  const { savedAt: _nextTime, ...after } = next as { savedAt?: unknown };
  return JSON.stringify(before) === JSON.stringify(after) ? previous.savedAt : now;
}

export const isDeskDraftOld = (savedAt: unknown, now: number = Date.now()): boolean =>
  typeof savedAt === 'number' && isOld(savedAt, now);
