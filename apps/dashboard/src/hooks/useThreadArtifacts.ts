import { useEffect, useRef } from 'react';
import { useShowChannelAgentThreads } from './useShowChannelAgentThreads';
import { useQueryClient } from '@tanstack/react-query';
import { artifactWorkspaceTab } from '../components/AIScreen/Workspace/artifactKinds';
import { useConversationArtifacts } from '../components/AIScreen/Workspace/useConversationArtifacts';
import {
  conversationArtifactsQueryKey,
  subscribeToPanelFocus,
  subscribeToThreadPreference,
  type ConversationArtifact,
  type PanelFocusTarget,
  type ThreadPreference,
} from '../services/XyneAI/XyneAIArtifactsService';
import {
  announceNewThreadArtifact,
  announceThreadBrowser,
  requestThreadPanel,
  setThreadArtifactCount,
} from './useThreadArtifactsPane';

const NO_ARTIFACTS: readonly ConversationArtifact[] = [];

const openedFocus = new Map<string, number>();

export function openPanelFocus(
  conversationId: string,
  target: PanelFocusTarget,
  at: number,
): boolean {
  const opened = openedFocus.get(conversationId);
  if (opened !== undefined && opened >= at) {
    return false;
  }
  openedFocus.set(conversationId, at);
  if ('browser' in target) {
    announceThreadBrowser(conversationId);
  } else if ('artifact' in target) {
    announceNewThreadArtifact(
      conversationId,
      target.artifact.id,
      artifactWorkspaceTab(target.artifact.kind),
    );
  }
  requestThreadPanel(conversationId);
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

const APPLIED_PREFERENCE_KEY = 'xyne:agent-thread-preference-at';

function readAppliedPreferenceAt(): number {
  try {
    return Number(window.localStorage.getItem(APPLIED_PREFERENCE_KEY)) || 0;
  } catch {
    return 0;
  }
}

export function takeThreadPreference(preference: ThreadPreference): boolean {
  if (preference.at <= readAppliedPreferenceAt()) {
    return false;
  }
  try {
    window.localStorage.setItem(APPLIED_PREFERENCE_KEY, String(preference.at));
  } catch {
    return false;
  }
  return true;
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
  const { showChannelAgentThreads, setShowChannelAgentThreads } = useShowChannelAgentThreads();
  const sidebarPreference = useRef({ showChannelAgentThreads, setShowChannelAgentThreads });
  sidebarPreference.current = { showChannelAgentThreads, setShowChannelAgentThreads };

  useEffect(() => {
    if (!watchedId) {
      return;
    }
    return subscribeToThreadPreference(preference => {
      if (!takeThreadPreference(preference)) {
        return;
      }
      const sidebar = sidebarPreference.current;
      if (sidebar.showChannelAgentThreads !== preference.showChannelAgentThreads) {
        sidebar.setShowChannelAgentThreads(preference.showChannelAgentThreads);
      }
    });
  }, [watchedId]);

  useEffect(() => {
    if (!watchedId) {
      return;
    }
    return subscribeToPanelFocus((focusedId, target, at) => {
      if (focusedId === watchedId) {
        openPanelFocus(focusedId, target, at);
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
