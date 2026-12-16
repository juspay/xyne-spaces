import type { ConversationRef } from '@xyne/shared/messages';

export const scopeKey = (ref: ConversationRef): string =>
  ref.kind === 'thread' ? `t:${ref.channelId}:${ref.conversationId}` : `c:${ref.channelId}`;

const listeners = new Map<string, Set<() => void>>();
const versions = new Map<string, number>();

export function subscribeScope(scope: string, listener: () => void): () => void {
  const set = listeners.get(scope) ?? new Set();
  set.add(listener);
  listeners.set(scope, set);
  return () => {
    set.delete(listener);
    if (set.size === 0 && listeners.get(scope) === set) listeners.delete(scope);
  };
}

/** True while a chat or thread of the scope is on screen (it subscribes to the scope). */
export const isScopeOpen = (scope: string): boolean => (listeners.get(scope)?.size ?? 0) > 0;

/** Changes on every notify; a store snapshot for useSyncExternalStore. */
export const scopeVersion = (scope: string): number => versions.get(scope) ?? 0;

export const notifyScope = (scope: string): void => {
  versions.set(scope, scopeVersion(scope) + 1);
  listeners.get(scope)?.forEach(l => l());
};

// When the server last answered for a scope: live sync on each emission, a one-shot fetch at its start.
const answered = new Map<string, number>();

export const markAnswered = (scope: string, at: number): void => {
  answered.set(scope, Math.max(answered.get(scope) ?? 0, at));
};

/** The answers belong to one database: another owner's chats start over. */
export const resetAnswered = (): void => answered.clear();

/** True when a server answer newer than `at` was already taken for the scope. */
export const answeredAfter = (scope: string, at: number): boolean =>
  (answered.get(scope) ?? 0) > at;
