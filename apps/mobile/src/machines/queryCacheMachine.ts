import { AppState, type NativeEventSubscription } from 'react-native';
import type { ChatCacheEntityKind } from '../services/chatCacheTypes';
import { mmkvStorageAdapter } from '../services/mmkvStorageAdapter';
import { importSharedMmkvCache } from '../services/localStorage';
import { getActiveWorkspaceId } from '../utils/activeWorkspace';
import {
  queryCacheActor,
  setupQueryCachePersistence as _setupPersistence,
  hydrateQueryCacheFromStorage as _hydrateFromStorage,
  flushQueryCachePersistence,
  type CacheEntry,
} from '@xyne/shared/machines';

// Per-entity chat persistence in @xyne/shared is bounded and dirty-reference
// aware, and always uses the debounced write path. The MMKV adapter defers
// every write while the app is suspending.

export {
  queryCacheMachine,
  queryCacheActor,
  getChannelConversationsQueryHash,
  FINGERPRINT_FIELD,
  type CacheEntry,
  type QueryCacheContext,
  type QueryCacheEvent,
  type Conversation,
} from '@xyne/shared/machines';

/**
 * Setup persistence using MMKV (native-specific).
 */
export const setupQueryCachePersistence = (userId: string, schemaVersion: string): void => {
  const workspaceId = getPersistenceWorkspaceId();
  const setupKey = getQueryCacheSetupKey(userId, schemaVersion, workspaceId);
  if (queryCachePersistenceSetupKey === setupKey) return;

  setupQueryCachePersistenceLifecycle();
  _setupPersistence(mmkvStorageAdapter, userId, schemaVersion);
  queryCachePersistenceSetupKey = setupKey;
};

let queryCachePersistenceSetupKey: string | null = null;

const getPersistenceWorkspaceId = (): string =>
  getActiveWorkspaceId() ?? mmkvStorageAdapter.getGlobalUserContext().workspaceId ?? '';

const getQueryCacheSetupKey = (
  userId: string,
  schemaVersion: string,
  workspaceId: string,
): string => `${userId}:${schemaVersion}:${workspaceId}`;

/**
 * Register the synchronous storage reader before a protected chat screen can
 * render. Hydration remains asynchronous and owned by InitialStateLoader; this
 * helper only installs the shared adapter pointer and is safe to call repeatedly.
 */
export const ensureQueryCacheStorageReady = (): boolean => {
  const { userId, schemaVersion } = mmkvStorageAdapter.getGlobalUserContext();
  if (!userId || !schemaVersion) {
    // A sign-out clears the global context. Forget the previous identity so a
    // later login of the same user creates a fresh persistence binding.
    queryCachePersistenceSetupKey = null;
    return false;
  }

  setupQueryCachePersistence(userId, schemaVersion);
  return true;
};

type SavedChat = { kind: ChatCacheEntityKind; id: string; channelId: string | undefined };

/** Every chat this phone keeps a copy of, in memory or on disk, with the channel it belongs to. */
export const listSavedChats = async (): Promise<SavedChat[]> => {
  const { channelConversations, threadConversations } = queryCacheActor.getSnapshot().context;
  const onDisk = await mmkvStorageAdapter.loadChatEntities();
  return [
    ...Object.keys(channelConversations).map(id => ({
      kind: 'channel' as const,
      id,
      channelId: id,
    })),
    ...Object.entries(threadConversations).map(([id, { channelId }]) => ({
      kind: 'thread' as const,
      id,
      channelId,
    })),
    ...onDisk.map(({ kind, id, value }) => ({
      kind,
      id,
      channelId: kind === 'channel' ? id : (value as { channelId?: string }).channelId,
    })),
  ];
};

/** Deletes the phone's saved copy of a channel's messages, from memory and from disk. */
export const forgetSavedChannel = (channelId: string): void => {
  const conversationsData = { ...queryCacheActor.getSnapshot().context.channelConversations };
  delete conversationsData[channelId];
  queryCacheActor.send({ type: 'HYDRATE_CONVERSATIONS', conversationsData });
  mmkvStorageAdapter.removeChatEntity('channel', channelId);
};

/** Deletes the phone's saved copy of a thread, from memory and from disk. */
export const forgetSavedThread = (conversationId: string): void => {
  const threadConversationsData = {
    ...queryCacheActor.getSnapshot().context.threadConversations,
  };
  delete threadConversationsData[conversationId];
  queryCacheActor.send({ type: 'HYDRATE_THREAD_CONVERSATIONS', threadConversationsData });
  mmkvStorageAdapter.removeChatEntity('thread', conversationId);
};

type SavedRow = {
  id?: string;
  channelId?: string;
  initialMessageId?: string;
  actorAction?: string;
  updatedAt?: number;
};

/**
 * Deletes the matching rows from every saved query result (pins, thread cards, Activity), in
 * memory and on disk. A result that is one row, not a list, is emptied and loads again when shown.
 */
export const forgetSavedRows = async (isForgotten: (row: SavedRow) => boolean): Promise<void> => {
  const onDisk = (await mmkvStorageAdapter.loadContext()) ?? {};
  const inMemory = Object.fromEntries(queryCacheActor.getSnapshot().context.cache);
  const cleaned: Record<string, CacheEntry<unknown>> = {};

  for (const [key, entry] of Object.entries({ ...onDisk, ...inMemory })) {
    const result: unknown = (entry as Partial<CacheEntry<unknown>> | null)?.data;
    if (!Array.isArray(result)) continue;
    const [rows, ...details] = result as [SavedRow | SavedRow[] | null, ...unknown[]];
    const all = Array.isArray(rows) ? rows : [rows];
    const kept = all.filter(row => !row || !isForgotten(row));
    if (kept.length === all.length) continue;
    const data: unknown = Array.isArray(rows) ? [kept, ...details] : undefined;
    cleaned[key] = {
      ...(entry as CacheEntry<unknown>),
      data: data as CacheEntry<unknown>['data'],
    };
  }

  const inMemoryKeys = Object.keys(cleaned).filter(key => key in inMemory);
  if (inMemoryKeys.length > 0) {
    const cacheData = { ...inMemory };
    for (const key of inMemoryKeys) cacheData[key] = cleaned[key]!;
    queryCacheActor.send({ type: 'HYDRATE_CACHE', cacheData });
  }
  await Promise.all(
    Object.entries(cleaned).map(([key, entry]) =>
      mmkvStorageAdapter.saveContextProperty(key, entry),
    ),
  );
};

let lifecycleSubscription: NativeEventSubscription | null = null;

function setupQueryCachePersistenceLifecycle(): void {
  if (lifecycleSubscription) {
    return;
  }

  mmkvStorageAdapter.setQueryCacheWritesEnabled(AppState.currentState === 'active');
  if (AppState.currentState === 'active') {
    importSharedMmkvCache();
  }
  lifecycleSubscription = AppState.addEventListener('change', nextState => {
    if (nextState === 'background') {
      // The adapter must still accept writes while the shared persistence
      // coordinator flushes its dirty references. Disable writes only after
      // that synchronous flush has completed.
      flushQueryCachePersistence();
      mmkvStorageAdapter.setQueryCacheWritesEnabled(false);
      return;
    }

    // Keep writes enabled through transient iOS `inactive` states so the
    // subsequent `background` transition can flush the pending queue.
    if (nextState === 'active') {
      importSharedMmkvCache();
      mmkvStorageAdapter.setQueryCacheWritesEnabled(true);
    }
  });
}

/**
 * Hydrate query cache from MMKV (native-specific).
 */
export const hydrateQueryCacheFromStorage = async (
  userId: string,
  schemaVersion: string,
): Promise<boolean> => {
  importSharedMmkvCache();
  return _hydrateFromStorage(mmkvStorageAdapter, userId, schemaVersion);
};
