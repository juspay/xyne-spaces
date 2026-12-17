import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { artifactWorkspaceTab } from '../components/AIScreen/Workspace/artifactKinds';
import { useConversationArtifacts } from '../components/AIScreen/Workspace/useConversationArtifacts';
import {
  conversationArtifactsQueryKey,
  subscribeToPanelFocus,
  type ConversationArtifact,
} from '../services/XyneAI/XyneAIArtifactsService';
import { announceNewThreadArtifact, setThreadArtifactCount } from './useThreadArtifactsPane';

const NO_ARTIFACTS: readonly ConversationArtifact[] = [];

const openedFocus = new Map<string, number>();

export function openPanelFocus(
  conversationId: string,
  artifact: ConversationArtifact,
  at: number,
): boolean {
  const opened = openedFocus.get(conversationId);
  if (opened !== undefined && opened >= at) {
    return false;
  }
  openedFocus.set(conversationId, at);
  announceNewThreadArtifact(conversationId, artifact.id, artifactWorkspaceTab(artifact.kind));
  return true;
}

function newestCreated(
  artifacts: readonly ConversationArtifact[],
  known: ReadonlySet<string>,
): ConversationArtifact | null {
  let newest: ConversationArtifact | null = null;
  for (const artifact of artifacts) {
    if (known.has(artifact.id) || artifact.kind === 'UPLOAD') {
      continue;
    }
    if (!newest || Date.parse(artifact.createdAt) > Date.parse(newest.createdAt)) {
      newest = artifact;
    }
  }
  return newest;
}

export function useThreadArtifacts(
  conversationId: string | null | undefined,
  lastAgentActivityAt: number | null | undefined,
): void {
  const queryClient = useQueryClient();
  const agentActivityAt = lastAgentActivityAt ?? null;
  const watchedId = conversationId && agentActivityAt !== null ? conversationId : null;
  const { artifacts, isLoading } = useConversationArtifacts(watchedId);
  const seenActivity = useRef<{ conversationId: string; at: number } | null>(null);
  const knownArtifacts = useRef<{ conversationId: string; ids: ReadonlySet<string> } | null>(null);

  useEffect(() => {
    if (!watchedId) {
      return;
    }
    return subscribeToPanelFocus((focusedId, artifact, at) => {
      if (focusedId === watchedId) {
        openPanelFocus(focusedId, artifact, at);
      }
    });
  }, [watchedId]);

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
    setThreadArtifactCount(conversationId, watchedId ? artifacts.length : 0);
  }, [conversationId, watchedId, artifacts.length, isLoading]);

  useEffect(() => {
    if (!conversationId) {
      knownArtifacts.current = null;
      return;
    }
    if (watchedId && isLoading) {
      return;
    }
    const current = watchedId ? artifacts : NO_ARTIFACTS;
    const known = knownArtifacts.current;
    knownArtifacts.current = {
      conversationId,
      ids: new Set(current.map(artifact => artifact.id)),
    };
    if (known?.conversationId !== conversationId) {
      return;
    }
    const created = newestCreated(current, known.ids);
    if (created) {
      announceNewThreadArtifact(conversationId, created.id, artifactWorkspaceTab(created.kind));
    }
  }, [conversationId, watchedId, artifacts, isLoading]);
}
