import type { ConversationRef } from '@xyne/shared/messages';

export const scopeKey = (ref: ConversationRef): string =>
  ref.kind === 'thread' ? `t:${ref.channelId}:${ref.conversationId}` : `c:${ref.channelId}`;

const listeners = new Map<string, Set<() => void>>();

export function subscribeScope(scope: string, listener: () => void): () => void {
  const set = listeners.get(scope) ?? new Set();
  set.add(listener);
  listeners.set(scope, set);
  return () => set.delete(listener);
}

export const notifyScope = (scope: string): void => listeners.get(scope)?.forEach(l => l());
