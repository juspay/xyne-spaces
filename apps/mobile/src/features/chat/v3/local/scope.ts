import type { ConversationRef } from '@xyne/shared/messages';

export const scopeKey = (ref: ConversationRef): string =>
  ref.kind === 'thread' ? `t:${ref.channelId}:${ref.conversationId}` : `c:${ref.channelId}`;

const listeners = new Map<string, Set<() => void>>();
const versions = new Map<string, number>();

export function subscribeScope(scope: string, listener: () => void): () => void {
  const set = listeners.get(scope) ?? new Set();
  set.add(listener);
  listeners.set(scope, set);
  return () => set.delete(listener);
}

/** Changes on every notify; a store snapshot for useSyncExternalStore. */
export const scopeVersion = (scope: string): number => versions.get(scope) ?? 0;

export const notifyScope = (scope: string): void => {
  versions.set(scope, scopeVersion(scope) + 1);
  listeners.get(scope)?.forEach(l => l());
};
