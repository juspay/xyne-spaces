import { registerSyncStorage } from '@xyne/shared/platform';
import type { User } from './AuthServices';
import { USER_CACHE_KEY } from '@/src/storage/mmkv/keyPolicy';
import { deleteKeys, getJson, getString, lotusStorage, setJson, setString } from './localStorage';
import { CHAT_DRAFTS_KEY, keepChatDraftTimes, pruneOldDrafts } from './draftRetention';

export type StorageMember = Pick<User, 'user_id' | 'email'>;

const PENDING_KEY = 'pendingMessages';
/** Drafts and their sync state, as saved before every person had their own. */
const UNOWNED_DRAFT_KEYS = /^(channel-draft-message|xyne-draft-.+)$/;

let member: StorageMember | null = null;

const pendingKeyOf = (userId: string): string => `${userId}:${PENDING_KEY}`;

/**
 * Unsent messages belong to one workspace's user id. Drafts belong to the person, whose id differs
 * per workspace, so they go by email.
 */
const keyFor = (key: string): string | null => {
  if (!member) return null;
  return key === PENDING_KEY
    ? pendingKeyOf(member.user_id)
    : `${String(member.email).toLowerCase()}:${key}`;
};

const addTo = (key: string, entries: object | null): void =>
  setJson(key, { ...getJson<object>(key), ...entries });

/**
 * Older versions kept one set for everyone. An unsent message says who wrote it; a draft does not.
 * Added to what the member already has, as an older version may have run again since.
 */
function claimUnownedData(): void {
  const pending = getJson<Record<string, { senderId: string }>>(PENDING_KEY);
  for (const [messageId, entry] of Object.entries(pending ?? {})) {
    addTo(pendingKeyOf(entry.senderId), { [messageId]: entry });
  }
  const draftKeys = lotusStorage.getAllKeys().filter(key => UNOWNED_DRAFT_KEYS.test(key));
  for (const key of draftKeys) {
    const ownKey = keyFor(key);
    if (!ownKey) continue;
    if (key.startsWith('xyne-draft-')) setString(ownKey, getString(key) ?? '');
    else addTo(ownKey, getJson<object>(key));
  }
  deleteKeys([PENDING_KEY, ...draftKeys]);
}

export const getStorageMember = (): StorageMember | null => member;

/** Whose drafts and unsent messages are read and saved from now on. With no one, none are. */
export function setStorageMember(next: StorageMember | null): void {
  member = next;
  if (next) claimUnownedData();
}

setStorageMember(getJson<StorageMember>(USER_CACHE_KEY));
// Before the shared store reads drafts, so it never loads one past its 5 days.
pruneOldDrafts();

/**
 * Bridges shared's synchronous key-value abstraction to MMKV.
 *
 * Must be imported for its side effect BEFORE any module that touches
 * `@xyne/shared/machines`, because the shared state machine reads draft
 * storage synchronously at module init. `lotus/index.js` imports this
 * ahead of the app boot chain.
 */
registerSyncStorage({
  getItem: key => {
    const ownKey = keyFor(key);
    return ownKey && getString(ownKey);
  },
  setItem: (key, value) => {
    const ownKey = keyFor(key);
    if (!ownKey) return;
    setString(
      ownKey,
      key === CHAT_DRAFTS_KEY ? keepChatDraftTimes(getString(ownKey), value) : value,
    );
  },
  removeItem: key => {
    const ownKey = keyFor(key);
    if (ownKey) deleteKeys([ownKey]);
  },
});
