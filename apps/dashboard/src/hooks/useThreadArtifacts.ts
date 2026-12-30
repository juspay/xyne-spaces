import { useEffect, useRef } from 'react';
import { getAgentItemsOpenMode } from '../utils/agentItemsOpenMode';
import { useQueryClient } from '@tanstack/react-query';
import { useConversationArtifacts } from '../components/AIScreen/Workspace/useConversationArtifacts';
import {
  conversationArtifactsQueryKey,
  type ConversationArtifact,
} from '../services/XyneAI/XyneAIArtifactsService';
import {
  announceNewThreadArtifact,
  setThreadArtifactCount,
  setThreadArtifactsLoadFailed,
} from './useThreadArtifactsPane';

const NO_ARTIFACTS: readonly ConversationArtifact[] = [];
const OPENS_ON_CLICK_ONLY: ReadonlySet<ConversationArtifact['kind']> = new Set(['PAGE', 'LINK']);

function newlyCreated(
  artifacts: readonly ConversationArtifact[],
  known: ReadonlySet<string>,
): ConversationArtifact[] {
  return artifacts
    .filter(artifact => !known.has(artifact.id) && artifact.kind !== 'UPLOAD')
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

export function useThreadArtifacts(
  conversationId: string | null | undefined,
  lastAgentActivityAt: number | null | undefined,
): void {
  const queryClient = useQueryClient();
  const agentActivityAt = lastAgentActivityAt ?? null;
  const watchedId = conversationId && agentActivityAt !== null ? conversationId : null;
  const { artifacts, isLoading, isError } = useConversationArtifacts(watchedId);
  const seenActivity = useRef<{ conversationId: string; at: number } | null>(null);
  const knownArtifacts = useRef<{ conversationId: string; ids: ReadonlySet<string> } | null>(null);

  useEffect(() => {
    if (!watchedId || agentActivityAt === null) {
      seenActivity.current = null;
      return;
    }
    const seen = seenActivity.current;
    seenActivity.current = { conversationId: watchedId, at: agentActivityAt };
    if (seen?.conversationId === watchedId && seen.at !== agentActivityAt) {
      void queryClient.invalidateQueries({ queryKey: conversationArtifactsQueryKey(watchedId) });
    }
  }, [watchedId, agentActivityAt, queryClient]);

  useEffect(() => {
    if (!conversationId || isLoading) {
      return;
    }
    if (watchedId && isError && artifacts.length === 0) {
      setThreadArtifactsLoadFailed(conversationId);
      return;
    }
    setThreadArtifactCount(conversationId, watchedId ? artifacts.length : 0);
  }, [conversationId, watchedId, artifacts.length, isLoading, isError]);

  useEffect(() => {
    if (!conversationId) {
      knownArtifacts.current = null;
      return;
    }
    if (watchedId && (isLoading || (isError && artifacts.length === 0))) {
      return;
    }
    const current = watchedId ? artifacts : NO_ARTIFACTS;
    const known = knownArtifacts.current;
    knownArtifacts.current = {
      conversationId,
      ids: new Set(current.map(artifact => artifact.id)),
    };
    if (known?.conversationId !== conversationId || getAgentItemsOpenMode() !== 'side-panel') {
      return;
    }
    for (const created of newlyCreated(current, known.ids)) {
      if (OPENS_ON_CLICK_ONLY.has(created.kind)) continue;
      announceNewThreadArtifact(conversationId, created.id);
    }
  }, [conversationId, watchedId, artifacts, isLoading, isError]);
}
